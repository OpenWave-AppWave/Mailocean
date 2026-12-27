"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { RemoveDialog } from "@/app/(app)/integrations/remove-dialog";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { SteadyList } from "@/components/steady-list";
import { useErrorText } from "@/lib/error-text";
import { deleteSegmentAction, saveSegmentAction, type SegmentFormInput, segmentSizeAction } from "../actions";

type Rule = SegmentFormInput["rules"][number];
type Props = { id: string | null; brandId: string; lists: { value: string; label: string }[]; fields: string[]; ownFields: string[]; initial: SegmentFormInput };

export function SegmentForm({ id, brandId, lists, fields, ownFields, initial }: Props) {
  const t = useTranslations("marketing.segments");
  const errorText = useErrorText("marketing");
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(initial.name);
  const [rules, setRules] = useState<Rule[]>(initial.rules);
  // One for each rule, so that a second Enter on "Remove" does not find itself on the next one.
  const [keys, setKeys] = useState(() => initial.rules.map((_, i) => i));
  const [size, setSize] = useState<{ of: string; people?: number; error?: string }>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const asked = JSON.stringify(rules);
  // Counted while the conditions change, a moment after the last key.
  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      const result = await segmentSizeAction(brandId, JSON.parse(asked) as Rule[]);
      if (current) setSize({ of: asked, ...result });
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [brandId, asked]);

  const kinds = [...(lists.length ? ["list" as const] : []), "joined" as const, "clicked" as const, "field" as const];
  const empty = (kind: Rule["kind"]): Rule => {
    if (kind === "list") return { kind, listId: lists[0].value };
    if (kind === "joined") return { kind, when: "after", day: "" };
    if (kind === "clicked") return { kind, did: true, days: 90 };
    return { kind, name: fields[0], value: "" };
  };
  const put = (at: number, rule: Rule) => setRules(rules.map((old, i) => (i === at ? rule : old)));
  const fieldName = (key: string) => (ownFields.includes(key) ? t(`fields.${key}`) : key);

  const values = (rule: Rule, i: number) => {
    const n = i + 1;
    switch (rule.kind) {
      case "list":
        return <Select aria-label={t("list", { n })} value={rule.listId} onValueChange={(listId) => put(i, { ...rule, listId })} options={lists} />;
      case "joined":
        return (
          <>
            <Select aria-label={t("when", { n })} value={rule.when} onValueChange={(when) => put(i, { ...rule, when: when as "before" | "after" })} options={(["after", "before"] as const).map((value) => ({ value, label: t(value) }))} />
            <Input type="date" aria-label={t("day", { n })} required value={rule.day} onChange={(e) => put(i, { ...rule, day: e.target.value })} />
          </>
        );
      case "clicked":
        return (
          <>
            <Select aria-label={t("did", { n })} value={rule.did ? "did" : "didNot"} onValueChange={(did) => put(i, { ...rule, did: did === "did" })} options={(["did", "didNot"] as const).map((value) => ({ value, label: t(`clicks.${value}`) }))} />
            <span className="flex items-center gap-2 text-sm">
              <Input type="number" aria-label={t("days", { n })} required min={1} max={365} className="w-20" value={String(rule.days)} onChange={(e) => put(i, { ...rule, days: e.target.value })} />
              {t("daysUnit")}
            </span>
          </>
        );
      case "field":
        return (
          <>
            <Select aria-label={t("field", { n })} value={rule.name} onValueChange={(field) => put(i, { ...rule, name: field })} options={[...new Set([...fields, rule.name])].map((value) => ({ value, label: fieldName(value) }))} />
            <Input aria-label={t("value", { n })} placeholder={t("emptyValue")} maxLength={200} value={rule.value} onChange={(e) => put(i, { ...rule, value: e.target.value })} />
          </>
        );
    }
  };

  return (
    <form
      method="post"
      className="surface-panel grid gap-5 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(undefined);
          const result = await saveSegmentAction(id ? { id } : { brandId }, { name, rules });
          if (!result.ok) return setError(errorText(result.error));
          toast({ title: t("saved") });
          router.push("/marketing/subscribers");
        });
      }}
    >
      <div className="max-w-md">
        <Field id="segment-name" label={t("name")} placeholder={t("nameExample")} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      </div>
      <fieldset className="grid gap-3">
        <legend className="mb-1.5 text-sm font-medium">{t("rules")}</legend>
        <SteadyList>
          <ul className="grid gap-3">
            {rules.map((rule, i) => (
              <li key={keys[i]} className="grid items-center gap-2 @2xl/main:grid-cols-[14rem_1fr_1fr_auto]">
                <Select aria-label={t("kind", { n: i + 1 })} value={rule.kind} onValueChange={(kind) => put(i, empty(kind as Rule["kind"]))} options={kinds.map((kind) => ({ value: kind, label: t(`kinds.${kind}`) }))} />
                {values(rule, i)}
                <Button
                  type="button"
                  variant="destructive-ghost"
                  className="justify-self-start @2xl/main:col-start-4"
                  aria-label={t("removeRule", { n: i + 1 })}
                  disabled={rules.length === 1}
                  onClick={() => {
                    setRules(rules.filter((_, at) => at !== i));
                    setKeys(keys.filter((_, at) => at !== i));
                  }}
                >
                  {t("remove")}
                </Button>
              </li>
            ))}
          </ul>
        </SteadyList>
        <div>
          <Button
            type="button"
            variant="secondary"
            disabled={rules.length >= 10}
            onClick={() => {
              setRules([...rules, empty("field")]);
              setKeys([...keys, (keys.at(-1) ?? 0) + 1]);
            }}
          >
            {t("addRule")}
          </Button>
        </div>
      </fieldset>
      <p role="status" className="text-sm tabular-nums">
        {size?.of !== asked ? t("counting") : size.people !== undefined ? t("people", { count: size.people }) : size.error === "segment_invalid" ? t("incomplete") : errorText(size.error ?? "generic")}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" pending={pending}>
          {t("save")}
        </Button>
        {id && (
          <RemoveDialog
            trigger={t("delete")}
            title={t("deleteTitle", { name: initial.name })}
            body={t("deleteBody")}
            confirm={t("delete")}
            disabled={pending}
            onConfirm={() =>
              start(async () => {
                const result = await deleteSegmentAction(id);
                if (!result.ok) return setError(errorText(result.error));
                toast({ title: t("deleted") });
                router.push("/marketing/subscribers");
              })
            }
          />
        )}
      </div>
      <FormMessage error={error} />
    </form>
  );
}
