// Small form helpers shared by the dialogs.
import { FormHelperText, HelperText, HelperTextItem } from '@patternfly/react-core';
import type { ReactNode } from 'react';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function fieldError(text: ReactNode, id?: string) {
  return (
    <FormHelperText>
      <HelperText>
        <HelperTextItem variant="error" data-testid={id ? `error-${id}` : undefined}>
          {text}
        </HelperTextItem>
      </HelperText>
    </FormHelperText>
  );
}

/** A caution that does not block the dialog. */
export function fieldWarning(text: ReactNode, id?: string) {
  return (
    <FormHelperText>
      <HelperText>
        <HelperTextItem variant="warning" hasIcon data-testid={id ? `warning-${id}` : undefined}>
          {text}
        </HelperTextItem>
      </HelperText>
    </FormHelperText>
  );
}

export function fieldHelp(text: ReactNode) {
  return (
    <FormHelperText>
      <HelperText>
        <HelperTextItem>{text}</HelperTextItem>
      </HelperText>
    </FormHelperText>
  );
}

/** Width of a short field: PF puts `style` of TextInput / FormSelect on the inner element, not on its wrapper. */
export function Narrow({ width = 140, children }: { width?: number; children: ReactNode }) {
  return <div style={{ maxWidth: width }}>{children}</div>;
}

/** A non-negative integer typed as text ("" is no value). */
export const digits = (v: string) => v.replace(/\D/g, '');
export const isInt = (v: string) => /^\d+$/.test(v);
