import { deflateRawSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { cpuTimer } from "@/test/cpu-timer";
import { isReportSubject, parseAggregate, unpackReport } from "./dmarc";

const XML = `<?xml version="1.0" encoding="UTF-8" ?>
<feedback>
  <report_metadata><org_name>google.com</org_name><email>noreply-dmarc-support@google.com</email><report_id>1234567890</report_id>
    <date_range><begin>1765756800</begin><end>1765843199</end></date_range></report_metadata>
  <policy_published><domain>Firma.pl</domain><adkim>r</adkim><aspf>r</aspf><p>none</p></policy_published>
  <record><row><source_ip>198.51.100.7</source_ip><count>12</count><policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>fail</spf></policy_evaluated></row>
    <identifiers><header_from>firma.pl</header_from></identifiers></record>
  <record><row><source_ip>203.0.113.9</source_ip><count>3</count><policy_evaluated><disposition>none</disposition><dkim>fail</dkim><spf>fail</spf></policy_evaluated></row>
    <identifiers><header_from>firma.pl</header_from></identifiers></record>
  <record><row><source_ip>not an ip</source_ip><count>1</count></row></record>
</feedback>`;

/** A one-file zip, as receivers send it (method 8, sizes in the central directory). */
function zip(name: string, content: string) {
  const data = deflateRawSync(Buffer.from(content));
  const file = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(file.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(Buffer.byteLength(content), 24);
  central.writeUInt16LE(file.length, 28);
  central.writeUInt32LE(0, 42);
  const centralAt = local.length + file.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + file.length, 12);
  end.writeUInt32LE(centralAt, 16);
  return Buffer.concat([local, file, data, central, file, end]);
}

describe("DMARC aggregate reports", () => {
  it("unpacks gzip, zip and plain XML, and nothing else", () => {
    expect(unpackReport(gzipSync(XML))).toBe(XML);
    expect(unpackReport(zip("google.com!firma.pl!1765756800!1765843199.xml", XML))).toBe(XML);
    expect(unpackReport(Buffer.from(XML))).toBe(XML);
    expect(unpackReport(Buffer.from("%PDF-1.7"))).toBeNull();
    expect(unpackReport(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]))).toBeNull();
  });

  it("refuses a gzip that unpacks beyond the size limit", () => {
    expect(unpackReport(gzipSync(Buffer.alloc(11 * 1024 * 1024)))).toBeNull();
  });

  it("reads the reporter, the period, the domain and the valid rows", () => {
    expect(parseAggregate(XML)).toEqual({
      domain: "firma.pl",
      orgName: "google.com",
      reportId: "1234567890",
      begin: new Date(1765756800 * 1000),
      end: new Date(1765843199 * 1000),
      rows: [
        { ip: "198.51.100.7", count: 12, disposition: "none", dkim: "pass", spf: "fail", headerFrom: "firma.pl" },
        { ip: "203.0.113.9", count: 3, disposition: "none", dkim: "fail", spf: "fail", headerFrom: "firma.pl" },
      ],
    });
    expect(parseAggregate("<html>not a report</html>")).toBeNull();
  });

  it("recognises report subjects", () => {
    expect(isReportSubject("Report domain: firma.pl Submitter: google.com Report-ID: 123")).toBe(true);
    expect(isReportSubject("Re: Report domain")).toBe(false);
  });
});

describe("hostile reports", () => {
  it("reads a limited number of records, also of those it leaves out", () => {
    const record = (ip: string) => `<record><row><source_ip>${ip}</source_ip><count>1</count></row></record>`;
    const whole = (records: string) => XML.replace(/<record>[\s\S]*<\/record>/, () => records);
    expect(parseAggregate(whole(record("nobody").repeat(499) + record("192.0.2.1")))?.rows).toHaveLength(1);
    expect(parseAggregate(whole(record("nobody").repeat(500) + record("192.0.2.1")))?.rows).toEqual([]);
  });

  it("parses unclosed tags in linear time", () => {
    const opens = `<feedback>${"<report_metadata>".repeat(200_000)}`;
    const records = `<feedback><report_metadata><org_name>x</org_name><report_id>1</report_id><date_range><begin>1</begin><end>2</end></date_range></report_metadata><policy_published><domain>a.pl</domain></policy_published>${"<record>".repeat(200_000)}`;
    const took = cpuTimer();
    expect(parseAggregate(opens)).toBeNull();
    expect(parseAggregate(records)?.rows).toEqual([]);
    expect(took()).toBeLessThan(1000);
  });
});
