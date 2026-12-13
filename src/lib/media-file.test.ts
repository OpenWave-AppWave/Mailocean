import { describe, expect, it } from "vitest";
import { sampleGif, sampleJpeg, samplePng } from "@/test/media-samples";
import { displaySize, IMAGE_LIMIT, inspectFile, safeFileName } from "./media-file";

describe("inspectFile", () => {
  it("knows files by their bytes and strips JPEG and PNG metadata", () => {
    const png = inspectFile(samplePng(640, 480));
    expect(png).toMatchObject({ ok: true, kind: "image", contentType: "image/png", width: 640, height: 480 });
    expect(png.ok && (png.data.includes("secret-gps") || png.data.includes("secret-c2pa"))).toBe(false);
    expect(png.ok && png.data.includes("IEND")).toBe(true);

    // A phone trailer after the end of the image goes too.
    const jpeg = inspectFile(Buffer.concat([sampleJpeg(3, 2), Buffer.from("secret-trailer")]));
    expect(jpeg).toMatchObject({ ok: true, contentType: "image/jpeg", width: 3, height: 2 });
    expect(jpeg.ok && ["secret-gps", "secret-comment", "secret-trailer"].some((s) => jpeg.data.includes(s))).toBe(false);
    expect(jpeg.ok && jpeg.data.includes("JFIF") && jpeg.data.subarray(-2).equals(Buffer.from([0xff, 0xd9]))).toBe(true);

    const gif = inspectFile(sampleGif(10, 5));
    expect(gif).toMatchObject({ ok: true, contentType: "image/gif", width: 10, height: 5 });
    expect(gif.ok && gif.data.includes("secret")).toBe(false);
    expect(gif.ok && gif.data.includes("NETSCAPE2.0") && gif.data.at(-1) === 0x3b).toBe(true);
    expect(inspectFile(Buffer.from("%PDF-1.7\n…\n%%EOF"))).toMatchObject({ ok: true, kind: "pdf", width: null });
  });

  it("refuses other types, broken files, oversized files and huge images", () => {
    expect(inspectFile(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'))).toEqual({ ok: false, error: "unsupported_file" });
    expect(inspectFile(Buffer.from("<html>%PDF-"))).toEqual({ ok: false, error: "unsupported_file" });
    expect(inspectFile(samplePng().subarray(0, 40))).toEqual({ ok: false, error: "invalid_file" });
    expect(inspectFile(sampleJpeg().subarray(0, 30))).toEqual({ ok: false, error: "invalid_file" });
    expect(inspectFile(sampleGif().subarray(0, 30))).toEqual({ ok: false, error: "invalid_file" });
    expect(inspectFile(Buffer.concat([samplePng(), Buffer.alloc(IMAGE_LIMIT)]))).toEqual({ ok: false, error: "file_too_large" });
    expect(inspectFile(samplePng(5000, 10))).toEqual({ ok: false, error: "image_too_large" });
  });
});

describe("safeFileName", () => {
  it("keeps a readable base name and forces the real extension", () => {
    expect(safeFileName("C:\\Users\\ola\\Kot w kalendarzu.jpeg", "jpg")).toBe("Kot w kalendarzu.jpg");
    expect(safeFileName('../../evil"\r\n.svg', "png")).toBe("evil.png");
    expect(safeFileName("poradnik\u202Efdp.exe", "pdf")).toBe("poradnik fdp.pdf");
    expect(safeFileName("", "pdf")).toBe("file.pdf");
  });
});

describe("displaySize", () => {
  it("fits wide images into 480 px and keeps small ones", () => {
    expect(displaySize(960, 540)).toEqual({ width: 480, height: 270 });
    expect(displaySize(300, 200)).toEqual({ width: 300, height: 200 });
    expect(displaySize(null, 10)).toBeNull();
  });
});
