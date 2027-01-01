// Fields that choose engine (or provider) objects from a catalog of the BFF,
// with an ID field when the catalog does not give the list.
import { Checkbox, FormSelect, FormSelectOption, TextInput } from '@patternfly/react-core';
import { useState } from 'react';
import type { EngineItem } from '@asg-ui/shared';
import { useT } from '../i18n';

/** A select of engine objects, or an ID field when the engine does not give the list. */
export function EngineSelect({
  id,
  value,
  onChange,
  items,
  available,
  loading,
  empty,
  label = (x) => x.name,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  items: EngineItem[];
  available: boolean;
  loading: boolean;
  empty: string;
  label?: (x: EngineItem) => string;
  invalid?: boolean;
}) {
  const { t } = useT();
  if (!available) {
    return <TextInput id={id} value={value} onChange={(_e, v) => onChange(v.trim())} placeholder="00000000-0000-0000-0000-000000000000" validated={invalid ? 'error' : 'default'} />;
  }
  const known = items.some((x) => x.id === value);
  return (
    <FormSelect id={id} value={value} onChange={(_e, v) => onChange(v)} validated={invalid ? 'error' : 'default'}>
      <FormSelectOption value="" label={loading ? t('common.loading') : empty} />
      {value && !known && <FormSelectOption value={value} label={value} />}
      {items.map((x) => (
        <FormSelectOption key={x.id} value={x.id} label={label(x)} />
      ))}
    </FormSelect>
  );
}

/** Checkboxes of engine objects (hosts, affinity groups / labels, security groups), or IDs separated by commas. */
export function CheckList({
  id,
  items,
  selected,
  onChange,
  available,
  empty,
  hint,
}: {
  id: string;
  items: EngineItem[];
  selected: string[];
  onChange: (ids: string[]) => void;
  available: boolean;
  /** shown over the name of an item */
  hint?: (x: EngineItem) => string | undefined;
  /** shown when there is nothing to choose (default: none in the cluster) */
  empty?: string;
}) {
  const { t } = useT();
  const [text, setText] = useState(selected.join(', '));
  if (!available) {
    return (
      <TextInput
        id={id}
        value={text}
        onChange={(_e, v) => {
          setText(v);
          onChange(v.split(/[\s,]+/).filter(Boolean));
        }}
        placeholder={t('lt.idsPlaceholder')}
      />
    );
  }
  const shown = [...items, ...selected.filter((s) => !items.some((x) => x.id === s)).map((s) => ({ id: s, name: s }))];
  if (!shown.length) return <span className="asg-muted">{empty ?? t('lt.noneInCluster')}</span>;
  return (
    <div className="asg-checklist" data-testid={id}>
      {shown.map((x) => (
        <Checkbox
          key={x.id}
          id={`${id}-${x.name}`}
          label={hint ? <span title={hint(x)}>{x.name}</span> : x.name}
          isChecked={selected.includes(x.id)}
          onChange={(_e, on) => onChange(on ? [...selected, x.id] : selected.filter((s) => s !== x.id))}
        />
      ))}
    </div>
  );
}
