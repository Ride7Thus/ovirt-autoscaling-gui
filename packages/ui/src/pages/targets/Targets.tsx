// Notification targets: where lifecycle hooks and group notifications send
// their messages. webhook (HTTP POST signed with HMAC-SHA256 of the secret),
// Amazon SNS / SQS (or a compatible service at endpoint_url) and AMQP
// (RabbitMQ). The secret (HMAC key, secret access key, AMQP password) is
// write-only: the service only says whether one is stored. Test sends one
// test notification and reports whether it was delivered. A target used by a
// hook or a group cannot be removed (409 of the service).
import { Alert, Button, FormSelect, FormSelectOption, PageSection, TextInput } from '@patternfly/react-core';
import { useState } from 'react';
import type { NotificationTarget, NotificationTargetCreate, NotificationTargetUpdate, TargetType } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, useTargets } from '../../app/data';
import { formatTime } from '../../app/format';
import { isManaged } from '../../app/managed';
import { Mono, Muted, Tag } from '../../components/Bits';
import { ConfirmRemove, FormModal } from '../../components/Dialogs';
import { Checkbox, FormGroup } from '../../components/Help';
import { ManagedLabel } from '../../components/Managed';
import { useNotify } from '../../components/Notifications';
import { PageHeader } from '../../components/PageHeader';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT, type T } from '../../i18n';
import { fieldError, Narrow } from '../groups/fields';

const TYPES: TargetType[] = ['webhook', 'sns', 'sqs', 'amqp'];

export function targetTypeLabel(type: TargetType, t: T): string {
  return t(`target.type.${type}`);
}

/** Where the messages of a target go: the URL, or the topic of SNS. */
function destination(x: NotificationTarget): string {
  if (x.type === 'sns') return x.topic_arn ?? '';
  if (x.type === 'amqp') return `${x.url ?? ''}${x.exchange ? ` → ${x.exchange}` : ''}${x.routing_key ? ` / ${x.routing_key}` : ''}`;
  return x.url ?? '';
}

export function Targets() {
  const { t } = useT();
  const api = useApi();
  const notify = useNotify();
  const targets = useTargets();
  const [dialog, setDialog] = useState<{ kind: 'new' } | { kind: 'edit' | 'remove'; target: NotificationTarget } | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const remove = useApiMutation(
    async (x: NotificationTarget) => {
      await api.asg.DELETE('/v2/notification-targets/{target_id}', { params: { path: { target_id: x.id } } });
    },
    { invalidate: [keys.targets], success: (x) => t('target.removed', { name: x.name }) },
  );

  const test = async (x: NotificationTarget) => {
    setTesting(x.id);
    try {
      const r = (await api.asg.POST('/v2/notification-targets/{target_id}/test', { params: { path: { target_id: x.id } } })).data!;
      if (r.delivered) notify.success(t('target.testDelivered', { name: x.name }));
      else notify.error(t('target.testFailed', { name: x.name, error: r.error ?? '' }));
    } catch (e) {
      notify.error(t('target.testFailed', { name: x.name, error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setTesting(null);
    }
  };

  const columns: Column<NotificationTarget>[] = [
    { key: 'name', title: t('common.name'), render: (x) => [<b key="name">{x.name}</b>, <ManagedLabel key="managed" operator={x.operator} />], sort: (x) => x.name, nowrap: true },
    { key: 'type', title: t('target.type'), render: (x) => <Tag color="blue">{targetTypeLabel(x.type, t)}</Tag>, sort: (x) => x.type, nowrap: true },
    { key: 'destination', title: t('target.destination'), render: (x) => <Mono>{destination(x)}</Mono>, sort: (x) => destination(x) },
    { key: 'secret', title: t('target.secret'), render: (x) => (x.secret_set ? t('target.secretStored') : <Muted>—</Muted>), sort: (x) => (x.secret_set ? 1 : 0), nowrap: true },
    {
      key: 'used',
      title: t('target.usedBy'),
      render: (x) =>
        x.used_by?.length ? (
          <span className="asg-lines">
            {x.used_by.map((u) => (
              <span key={u}>{u}</span>
            ))}
          </span>
        ) : (
          <Muted>{t('target.unused')}</Muted>
        ),
      sort: (x) => x.used_by?.length ?? 0,
    },
    { key: 'updated', title: t('common.updatedAt'), render: (x) => formatTime(x.updated_at), sort: (x) => x.updated_at, nowrap: true },
  ];

  return (
    <>
      <PageHeader title={t('nav.targets')} crumbs={[{ label: t('nav.targets') }]} />
      <PageSection>
        <ResourceList
          id="targets"
          rows={targets.data}
          rowId={(x) => x.id}
          columns={columns}
          isLoading={targets.isLoading}
          error={targets.error}
          onRetry={() => targets.refetch()}
          onRefresh={() => targets.refetch()}
          managed={isManaged}
          searchText={(x) => `${x.name} ${x.type} ${x.operator?.name ?? ''} ${destination(x)} ${(x.used_by ?? []).join(' ')}`}
          emptyTitle={t('target.empty')}
          emptyBody={t('target.emptyBody')}
          defaultSort={{ key: 'name', dir: 'asc' }}
          actions={(sel) => (
            <>
              <Button variant="secondary" onClick={() => setDialog({ kind: 'new' })} data-testid="action-new">
                {t('common.new')}
              </Button>
              <Button variant="secondary" isDisabled={!sel || isManaged(sel)} onClick={() => sel && setDialog({ kind: 'edit', target: sel })} data-testid="action-edit">
                {t('common.edit')}
              </Button>
              <Button variant="secondary" isDisabled={!sel || isManaged(sel)} onClick={() => sel && setDialog({ kind: 'remove', target: sel })} data-testid="action-remove">
                {t('common.remove')}
              </Button>
              <Button variant="secondary" isDisabled={!sel || !!testing || isManaged(sel)} isLoading={!!sel && testing === sel.id} onClick={() => sel && test(sel)} data-testid="action-test">
                {t('target.test')}
              </Button>
            </>
          )}
        />
      </PageSection>
      {dialog?.kind === 'new' && <TargetDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && <TargetDialog target={dialog.target} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'remove' && (
        <ConfirmRemove
          id="remove-target"
          title={t('target.removeTitle')}
          isOpen
          onClose={() => setDialog(null)}
          onConfirm={() => remove.mutateAsync(dialog.target)}
          items={[dialog.target.name]}
          blocked={dialog.target.used_by?.length ? t('target.inUse', { users: dialog.target.used_by.join(', ') }) : undefined}
        />
      )}
    </>
  );
}

interface Form {
  name: string;
  type: TargetType;
  url: string;
  topicArn: string;
  region: string;
  endpointUrl: string;
  accessKeyId: string;
  exchange: string;
  routingKey: string;
  verifyTls: boolean;
  caFile: string;
  secret: string;
  removeSecret: boolean;
}

function fromTarget(x?: NotificationTarget): Form {
  return {
    name: x?.name ?? '',
    type: x?.type ?? 'webhook',
    url: x?.url ?? '',
    topicArn: x?.topic_arn ?? '',
    region: x?.region ?? '',
    endpointUrl: x?.endpoint_url ?? '',
    accessKeyId: x?.access_key_id ?? '',
    exchange: x?.exchange ?? '',
    routingKey: x?.routing_key ?? '',
    verifyTls: x?.verify_tls ?? true,
    caFile: x?.ca_file ?? '',
    secret: '',
    removeSecret: false,
  };
}

const scheme = (url: string) => (url.includes('://') ? url.split('://')[0].toLowerCase() : '');

/** What a target of its type needs (check_target of the service). */
function check(f: Form, t: T) {
  const s = scheme(f.url);
  const aws = f.type === 'sns' || f.type === 'sqs';
  return {
    name: !f.name.trim() ? t('common.required') : undefined,
    url:
      f.type === 'sns'
        ? undefined
        : (f.type === 'webhook' || f.type === 'sqs') && s !== 'http' && s !== 'https'
          ? t('target.needsHttp')
          : f.type === 'amqp' && s !== 'amqp' && s !== 'amqps'
            ? t('target.needsAmqp')
            : f.type === 'amqp' && /^amqps?:\/\/[^/@]*:[^/@]*@/.test(f.url)
              ? t('target.passwordInUrl')
              : undefined,
    topicArn: f.type === 'sns' && !f.topicArn.trim() ? t('common.required') : undefined,
    region: aws && !f.region.trim() ? t('common.required') : undefined,
    endpointUrl: aws && f.endpointUrl && !['http', 'https'].includes(scheme(f.endpointUrl)) ? t('target.needsHttp') : undefined,
  };
}

const opt = (v: string) => (v.trim() ? v.trim() : null);

function TargetDialog({ target, onClose }: { target?: NotificationTarget; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const isNew = !target;
  const [f, setF] = useState<Form>(() => fromTarget(target));
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const errors = check(f, t);
  const valid = !Object.values(errors).some(Boolean);
  const aws = f.type === 'sns' || f.type === 'sqs';
  const tls = f.type === 'webhook' || (f.type === 'amqp' && scheme(f.url) === 'amqps');

  const save = useApiMutation(
    async () => {
      const fields = {
        name: f.name.trim(),
        url: f.type === 'sns' ? null : opt(f.url),
        topic_arn: f.type === 'sns' ? opt(f.topicArn) : null,
        region: aws ? opt(f.region) : null,
        endpoint_url: aws ? opt(f.endpointUrl) : null,
        access_key_id: aws ? opt(f.accessKeyId) : null,
        exchange: f.type === 'amqp' ? opt(f.exchange) : null,
        routing_key: f.type === 'amqp' ? opt(f.routingKey) : null,
        verify_tls: f.verifyTls,
        ca_file: tls ? opt(f.caFile) : null,
      };
      if (isNew) {
        const body: NotificationTargetCreate = { ...fields, type: f.type, secret: opt(f.secret) };
        return (await api.asg.POST('/v2/notification-targets', { body })).data!;
      }
      const body: NotificationTargetUpdate = { ...fields };
      if (f.removeSecret) body.secret = '';
      else if (f.secret) body.secret = f.secret;
      return (await api.asg.PATCH('/v2/notification-targets/{target_id}', { params: { path: { target_id: target.id } }, body })).data!;
    },
    { invalidate: [keys.targets], success: (_a, x) => t(isNew ? 'target.created' : 'target.updated', { name: x.name }) },
  );

  const field = (id: string, label: string, key: keyof Form, opts: { required?: boolean; placeholder?: string; help?: string; error?: string; width?: number; type?: 'password' } = {}) => (
    <FormGroup label={label} help={opts.help} fieldId={`target-${id}`} isRequired={opts.required}>
      <Narrow width={opts.width ?? 2000}>
        <TextInput
          id={`target-${id}`}
          type={opts.type ?? 'text'}
          value={f[key] as string}
          onChange={(_e, v) => set(key, v as never)}
          placeholder={opts.placeholder}
          validated={opts.error && f[key] ? 'error' : 'default'}
          autoComplete={opts.type === 'password' ? 'new-password' : 'off'}
        />
      </Narrow>
      {opts.error && f[key] ? fieldError(opts.error, id) : null}
    </FormGroup>
  );

  const secretLabel = t(f.type === 'webhook' ? 'target.secretWebhook' : f.type === 'amqp' ? 'target.secretAmqp' : 'target.secretAws');
  const secretHelp = `${t(f.type === 'webhook' ? 'target.secretWebhookHelp' : f.type === 'amqp' ? 'target.secretAmqpHelp' : 'target.secretAwsHelp')} ${t('target.secretEncrypted')}`;
  return (
    <FormModal id="target" title={t(isNew ? 'target.newTitle' : 'target.editTitle')} isOpen onClose={onClose} onSubmit={() => save.mutateAsync(undefined)} canSubmit={valid} variant="medium">
      {field('name', t('common.name'), 'name', { required: true })}
      <FormGroup label={t('target.type')} help={t(`target.typeHelp.${f.type}`)} fieldId="target-type" isRequired>
        <Narrow width={320}>
          <FormSelect id="target-type" value={f.type} onChange={(_e, v) => set('type', v as TargetType)} isDisabled={!isNew}>
            {TYPES.map((x) => (
              <FormSelectOption key={x} value={x} label={targetTypeLabel(x, t)} />
            ))}
          </FormSelect>
        </Narrow>
      </FormGroup>
      {f.type === 'webhook' && field('url', t('target.url'), 'url', { required: true, placeholder: 'https://hooks.example.com/autoscaling', error: errors.url })}
      {f.type === 'sqs' && field('url', t('target.queueUrl'), 'url', { required: true, placeholder: 'https://sqs.eu-central-1.amazonaws.com/123456789012/asg-events', error: errors.url })}
      {f.type === 'sns' && field('topic', t('target.topicArn'), 'topicArn', { required: true, placeholder: 'arn:aws:sns:eu-central-1:123456789012:asg-events', error: errors.topicArn })}
      {f.type === 'amqp' && field('url', t('target.amqpUrl'), 'url', { required: true, placeholder: 'amqps://asg@rabbit.example.com:5671/ops', error: errors.url, help: t('target.amqpUrlHelp') })}
      {f.type === 'amqp' && field('exchange', t('target.exchange'), 'exchange', { width: 320, help: t('target.exchangeHelp') })}
      {f.type === 'amqp' && field('routing-key', t('target.routingKey'), 'routingKey', { width: 320 })}
      {aws && field('region', t('target.region'), 'region', { required: true, width: 220, placeholder: 'eu-central-1', error: errors.region })}
      {aws && field('endpoint', t('target.endpointUrl'), 'endpointUrl', { placeholder: 'http://localstack:4566', help: t('target.endpointUrlHelp'), error: errors.endpointUrl })}
      {aws && field('access-key', t('target.accessKeyId'), 'accessKeyId', { width: 320, help: t('target.accessKeyIdHelp') })}
      {field('secret', secretLabel, 'secret', {
        type: 'password',
        width: 420,
        placeholder: !isNew && target.secret_set ? t('target.secretKeep') : undefined,
        help: secretHelp,
      })}
      {!isNew && target.secret_set && (
        <FormGroup fieldId="target-remove-secret">
          <Checkbox id="target-remove-secret" label={t('target.removeSecret')} isChecked={f.removeSecret} isDisabled={!!f.secret} onChange={(_e, v) => set('removeSecret', v)} />
        </FormGroup>
      )}
      {tls && (
        <>
          <FormGroup fieldId="target-verify-tls">
            <Checkbox id="target-verify-tls" label={t('target.verifyTls')} isChecked={f.verifyTls} onChange={(_e, v) => set('verifyTls', v)} />
          </FormGroup>
          {field('ca-file', t('target.caFile'), 'caFile', { placeholder: '/etc/pki/tls/certs/ca-bundle.crt', help: t('target.caFileHelp') })}
        </>
      )}
      {tls && !f.verifyTls && <Alert variant="warning" isInline isPlain title={t('target.noVerifyWarning')} data-testid="target-no-verify" />}
    </FormModal>
  );
}
