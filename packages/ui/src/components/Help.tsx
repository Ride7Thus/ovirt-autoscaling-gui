// Hints of the forms: all of them are behind a round question mark, shown over it or when it has
// the focus. Errors and warnings are not hints, they stay under the field (pages/groups/fields.tsx).
import { Checkbox as PfCheckbox, FormGroup as PfFormGroup, Radio as PfRadio, Tooltip, type CheckboxProps, type FormGroupProps, type RadioProps } from '@patternfly/react-core';
import { OutlinedQuestionCircleIcon } from '@patternfly/react-icons';
import type { ReactNode } from 'react';
import { useT } from '../i18n';

export function Help({ id, children }: { id: string; children: ReactNode }) {
  const { t } = useT();
  return (
    <Tooltip content={<div data-testid={`help-text-${id}`}>{children}</div>} position="right" isContentLeftAligned maxWidth="380px">
      <button type="button" className="asg-help" aria-label={t('common.help')} data-testid={`help-${id}`}>
        <OutlinedQuestionCircleIcon />
      </button>
    </Tooltip>
  );
}

/** A field of a form; `help` is behind the question mark next to its label. */
export function FormGroup({ help, ...props }: Omit<FormGroupProps, 'labelIcon'> & { help?: ReactNode }) {
  return <PfFormGroup {...props} labelIcon={help ? <Help id={props.fieldId ?? 'field'}>{help}</Help> : undefined} />;
}

// The question mark is next to the label, not in it: a click on it does not change the choice.

/** A checkbox; its description is behind the question mark. */
export function Checkbox({ description, ...props }: Omit<CheckboxProps, 'ref'>) {
  return (
    <div className="asg-choice">
      <PfCheckbox {...props} />
      {description && <Help id={props.id}>{description}</Help>}
    </div>
  );
}

/** A radio button; its description is behind the question mark. */
export function Radio({ description, ...props }: Omit<RadioProps, 'ref'>) {
  return (
    <div className="asg-choice">
      <PfRadio {...props} />
      {description && <Help id={props.id}>{description}</Help>}
    </div>
  );
}
