// Tags as rows of two fields, key and value: "+ Add tag" adds a row, the minus
// button of a row removes it. Rows with an empty key and value are ignored.
import { Button, Flex, FlexItem, TextInput } from '@patternfly/react-core';
import { MinusCircleIcon, PlusCircleIcon } from '@patternfly/react-icons';
import { useT } from '../i18n';

export interface TagRow {
  /** stable React key of the row */
  id: number;
  key: string;
  value: string;
}

let nextId = 1;

export function tagRows(tags: Record<string, string> | undefined): TagRow[] {
  return Object.entries(tags ?? {}).map(([key, value]) => ({ id: nextId++, key, value }));
}

/** The tags of the rows, or the problem of the first bad row. */
export function rowsToTags(rows: TagRow[]): { tags: Record<string, string>; error?: { row: number; kind: 'keyRequired' | 'duplicate'; key: string } } {
  const tags: Record<string, string> = {};
  for (const [i, r] of rows.entries()) {
    const key = r.key.trim();
    const value = r.value.trim();
    if (!key && !value) continue;
    if (!key) return { tags, error: { row: i, kind: 'keyRequired', key } };
    if (key in tags) return { tags, error: { row: i, kind: 'duplicate', key } };
    tags[key] = value;
  }
  return { tags };
}

export function TagsEditor({ id, rows, onChange, errorRow }: { id: string; rows: TagRow[]; onChange: (rows: TagRow[]) => void; errorRow?: number }) {
  const { t } = useT();
  const update = (rowId: number, patch: Partial<TagRow>) => onChange(rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)));
  return (
    <div data-testid={`${id}-editor`}>
      {rows.map((r, i) => (
        <Flex key={r.id} spaceItems={{ default: 'spaceItemsSm' }} alignItems={{ default: 'alignItemsCenter' }} flexWrap={{ default: 'nowrap' }} style={{ marginBottom: 8 }} data-testid={`${id}-row-${i}`}>
          <FlexItem flex={{ default: 'flex_1' }}>
            <TextInput
              id={`${id}-key-${i}`}
              aria-label={t('group.tagKey')}
              placeholder={t('group.tagKey')}
              value={r.key}
              onChange={(_e, v) => update(r.id, { key: v })}
              validated={errorRow === i ? 'error' : 'default'}
            />
          </FlexItem>
          <FlexItem flex={{ default: 'flex_2' }}>
            <TextInput id={`${id}-value-${i}`} aria-label={t('group.tagValue')} placeholder={t('group.tagValue')} value={r.value} onChange={(_e, v) => update(r.id, { value: v })} />
          </FlexItem>
          <FlexItem>
            <Button variant="plain" aria-label={t('group.tagRemove')} title={t('group.tagRemove')} onClick={() => onChange(rows.filter((x) => x.id !== r.id))} data-testid={`${id}-remove-${i}`}>
              <MinusCircleIcon />
            </Button>
          </FlexItem>
        </Flex>
      ))}
      <Button variant="link" isInline icon={<PlusCircleIcon />} onClick={() => onChange([...rows, { id: nextId++, key: '', value: '' }])} data-testid={`${id}-add`}>
        {t('group.tagAdd')}
      </Button>
    </div>
  );
}
