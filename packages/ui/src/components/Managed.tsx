// Who manages an object that another service made for itself: the label next to its
// name in the lists and the notice on its page, with the link to what it belongs to.
import { Alert, Tooltip } from '@patternfly/react-core';
import { ExternalLinkAltIcon } from '@patternfly/react-icons';
import type { MouseEvent } from 'react';
import type { Operator } from '@asg-ui/shared';
import { openInWebAdmin, useAuth } from '../app/auth';
import { operatorTarget } from '../app/managed';
import { useT } from '../i18n';
import { Tag } from './Bits';

export function ManagedLabel({ operator }: { operator: Operator | null | undefined }) {
  const { t } = useT();
  if (!operator) return null;
  return (
    <>
      {' '}
      <Tooltip content={t('managed.help', { name: operator.name, user: operator.user_name })}>
        <span data-testid="managed-label">
          <Tag color="purple">{operator.name}</Tag>
        </span>
      </Tooltip>
    </>
  );
}

/** The page of the service about what the object belongs to: in its place of WebAdmin, else in a new tab. */
function OperatorLink({ operator }: { operator: Operator }) {
  const { t } = useT();
  const { embedded } = useAuth();
  const to = operatorTarget(operator);
  if (!to) return null;
  const onClick = (e: MouseEvent) => {
    if (!embedded || !to.place || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    openInWebAdmin({ place: to.place, ui: to.ui });
  };
  return (
    <a href={to.href} target="_blank" rel="noopener noreferrer" onClick={onClick} data-testid="managed-open">
      {t('managed.open', { name: operator.name })} <ExternalLinkAltIcon />
    </a>
  );
}

export function ManagedNotice({ operator }: { operator: Operator | null | undefined }) {
  const { t } = useT();
  if (!operator) return null;
  return (
    <Alert variant="info" isInline title={t('managed.title', { name: operator.name })} actionLinks={<OperatorLink operator={operator} />} data-testid="managed-notice">
      {t('managed.body', { name: operator.name, user: operator.user_name })}
    </Alert>
  );
}
