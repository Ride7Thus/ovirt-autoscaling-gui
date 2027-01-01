// Service info: the autoscaling service (GET /v2/info), its controller, the
// engine API and ovirt-provider-ovn as the BFF reaches them, and the version
// of this UI.
import { Alert, Card, CardBody, CardTitle, Grid, GridItem, PageSection } from '@patternfly/react-core';
import { useCapabilities } from '../app/capabilities';
import { useInfo, useProviderCatalog, useTemplates } from '../app/data';
import { formatTime } from '../app/format';
import { Mono, Muted, NotConfigured, UpDown, YesNo } from '../components/Bits';
import { Fields } from '../components/Details';
import { PageHeader } from '../components/PageHeader';
import { ErrorAlert, Loading } from '../components/States';
import { useT } from '../i18n';
import { errorMessage } from '@asg-ui/shared';

/** The administrator of the engine: `ovirt-autoscaling-setup engine-user` gives the service a user of its own */
export function isEngineAdmin(user: string | null | undefined): boolean {
  return user?.toLowerCase() === 'admin@internal';
}

export function ServiceInfo() {
  const { t } = useT();
  const info = useInfo();
  const caps = useCapabilities();
  const templates = useTemplates();
  const provider = useProviderCatalog();

  const engineState = !caps.data ? (
    <Muted>—</Muted>
  ) : !caps.data.engine ? (
    <span>
      <NotConfigured /> {t('service.engineOff')}
    </span>
  ) : templates.isError ? (
    <span>
      <UpDown up={false} /> {t('service.engineError', { error: errorMessage(templates.error) })}
    </span>
  ) : templates.data ? (
    <span>
      <UpDown up /> {t('service.engineOk', { n: templates.data.length })}
    </span>
  ) : (
    <Muted>{t('common.loading')}</Muted>
  );

  const providerState = !caps.data ? (
    <Muted>—</Muted>
  ) : !caps.data.provider ? (
    <span>
      <NotConfigured /> {t('service.providerOff')}
    </span>
  ) : provider.isError ? (
    <span>
      <UpDown up={false} /> {t('service.engineError', { error: errorMessage(provider.error) })}
    </span>
  ) : provider.data ? (
    <span>
      <UpDown up /> {t('service.providerOk', { n: provider.data.loadBalancers.length })}
    </span>
  ) : (
    <Muted>{t('common.loading')}</Muted>
  );

  return (
    <>
      <PageHeader title={t('nav.service')} crumbs={[{ label: t('nav.service') }]} />
      <PageSection>
        <Grid hasGutter>
          <GridItem lg={6} md={12}>
            <Card isCompact className="asg-card-accent" data-testid="service-backend">
              <CardTitle>{t('service.backend')}</CardTitle>
              <CardBody>
                {info.error ? (
                  <ErrorAlert error={info.error} onRetry={() => info.refetch()} />
                ) : !info.data ? (
                  <Loading />
                ) : (
                  <>
                    {isEngineAdmin(info.data.engine_user) && (
                      <Alert variant="warning" isInline isPlain title={t('service.engineUserAdmin')} style={{ marginBottom: 12 }} data-testid="engine-user-admin" />
                    )}
                    <Fields
                      columns={1}
                      items={[
                        [t('service.version'), <Mono key="v">{info.data.version}</Mono>],
                        [
                          t('service.controller'),
                          <span key="c" data-testid="controller-state">
                            <UpDown up={info.data.controller.healthy} /> {t(info.data.controller.healthy ? 'service.healthy' : 'service.unhealthy')}
                          </span>,
                        ],
                        [t('service.leader'), <YesNo key="l" value={info.data.controller.leader} />],
                        [t('service.metricsSource'), info.data.metrics_source],
                        [t('service.minPeriod'), t('common.minutes', { n: info.data.min_evaluation_period })],
                        [t('service.authPlugin'), info.data.auth_plugin],
                        [
                          t('service.engineUser'),
                          <span key="u" data-testid="engine-user">
                            {info.data.engine_user ? <Mono>{info.data.engine_user}</Mono> : <Muted>—</Muted>}
                          </span>,
                        ],
                      ]}
                    />
                  </>
                )}
              </CardBody>
            </Card>
          </GridItem>
          <GridItem lg={6} md={12}>
            <Card isCompact className="asg-card-accent" data-testid="service-ui">
              <CardTitle>{t('service.ui')}</CardTitle>
              <CardBody>
                {caps.error ? (
                  <ErrorAlert error={caps.error} />
                ) : !caps.data ? (
                  <Loading />
                ) : (
                  <Fields
                    columns={1}
                    items={[
                      [t('service.version'), <Mono key="v">{caps.data.version}</Mono>],
                      [t('service.commit'), <Mono key="c">{caps.data.build.commit}</Mono>],
                      [t('service.buildDate'), formatTime(caps.data.build.date)],
                      [t('service.engineApi'), <span key="e" data-testid="engine-state">{engineState}</span>],
                      [t('service.providerApi'), <span key="p" data-testid="provider-state">{providerState}</span>],
                    ]}
                  />
                )}
              </CardBody>
            </Card>
          </GridItem>
        </Grid>
      </PageSection>
    </>
  );
}
