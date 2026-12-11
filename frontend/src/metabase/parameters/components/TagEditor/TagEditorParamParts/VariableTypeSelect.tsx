import { t } from "ttag";

import { Select } from "metabase/ui";
import type { TemplateTagType } from "metabase-types/api";

import { ContainerLabel, InputContainer } from "./TagEditorParam";

const OPTIONS: Array<{ value: TemplateTagType; label: string }> = [
  {
    value: "text",
    get label() {
      return t`Text`;
    },
  },
  {
    value: "number",
    get label() {
      return t`Number`;
    },
  },
  {
    value: "date",
    get label() {
      return t`Date`;
    },
  },
  {
    value: "boolean",
    get label() {
      return t`Boolean`;
    },
  },
  {
    value: "dimension",
    get label() {
      return t`Field Filter`;
    },
  },
  {
    value: "temporal-unit",
    get label() {
      return t`Time grouping`;
    },
  },
  {
    value: "table",
    get label() {
      return t`Table`;
    },
  },
  // Michael and Associates fork: the email of whoever runs the question, filled in by the server.
  {
    value: "current-user-email",
    get label() {
      return t`Current user's email`;
    },
  },
];

export function VariableTypeSelect(props: {
  value: TemplateTagType;
  onChange: (value: TemplateTagType) => void;
}) {
  return (
    <InputContainer>
      <ContainerLabel>{t`Variable type`}</ContainerLabel>
      <Select
        value={props.value}
        placeholder={t`Select…`}
        onChange={props.onChange}
        data={OPTIONS}
        data-testid="variable-type-select"
      ></Select>
    </InputContainer>
  );
}
