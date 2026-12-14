import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Page,
  PageActionBar,
  PageActionBarRight,
  PageBlock,
  PageLayout,
  PageTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  api,
  useChannel,
  usePermissions,
} from '@vendure/dashboard';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  CourierConnectionStatus,
  CourierProviderInfo,
  formatMetadata,
  readCourierConnections,
  readCourierConnection,
  readCourierProviders,
} from './courier-data';
import { CourierCredentialsForm } from './courier-provider-form';
import {
  courierConnectionsDocument,
  courierProvidersDocument,
  removeCourierCredentialsDocument,
} from './graphql';

type DialogMode = 'add' | 'edit';

export function CourierServicesPage() {
  const activeChannel = readActiveChannel(useChannel());
  const { hasPermissions } = usePermissions();
  const canUpdate = hasPermissions(['UpdateCourierSettings']);
  const [providers, setProviders] = useState<CourierProviderInfo[]>([]);
  const [connections, setConnections] = useState<CourierConnectionStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<DialogMode>('add');
  const [dialogProviderCode, setDialogProviderCode] = useState('');
  const [removingProvider, setRemovingProvider] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [providersResult, connectionsResult] = await Promise.all([
        api.query(courierProvidersDocument),
        api.query(courierConnectionsDocument),
      ]);
      const loadedProviders = readCourierProviders(providersResult);
      setProviders(loadedProviders);
      setConnections(readCourierConnections(connectionsResult));
      setDialogProviderCode(
        current => current || loadedProviders[0]?.code || '',
      );
    } catch (error) {
      setLoadError(
        error instanceof Error
          ? error.message
          : 'Could not load courier settings',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, activeChannel?.id]);

  const connectionFor = (providerCode: string) =>
    connections.find(connection => connection.providerCode === providerCode);

  const openAdd = () => {
    const firstUnconfigured = providers.find(
      provider => !connectionFor(provider.code)?.configured,
    );
    setDialogMode('add');
    setDialogProviderCode(
      firstUnconfigured?.code ?? providers[0]?.code ?? '',
    );
    setDialogOpen(true);
  };

  const openProviderForm = (
    provider: CourierProviderInfo,
    mode: DialogMode,
  ) => {
    setDialogMode(mode);
    setDialogProviderCode(provider.code);
    setDialogOpen(true);
  };

  const removeCredentials = async (provider: CourierProviderInfo) => {
    if (
      !window.confirm(
        `Remove ${provider.name} credentials for this channel? Already-booked shipments are not affected.`,
      )
    ) {
      return;
    }
    setRemovingProvider(provider.code);
    try {
      const result = await api.mutate(removeCourierCredentialsDocument, {
        providerCode: provider.code,
      });
      setConnections(current =>
        upsertConnection(
          current,
          readCourierConnection(result, 'removeCourierCredentials'),
        ),
      );
      toast.success(`${provider.name} courier removed`);
    } catch (error) {
      toast.error(`Could not remove ${provider.name} courier`, {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setRemovingProvider('');
    }
  };

  const dialogProvider = providers.find(
    provider => provider.code === dialogProviderCode,
  );
  const dialogConnection = connectionFor(dialogProviderCode);

  return (
    <Page pageId="courier-services">
      <PageTitle>Courier Services</PageTitle>
      <PageActionBar>
        <PageActionBarRight>
          <Button type="button" disabled={!canUpdate} onClick={openAdd}>
            Add courier
          </Button>
        </PageActionBarRight>
      </PageActionBar>
      <PageLayout>
        <PageBlock
          column="main"
          blockId="courier-list"
          title="Couriers"
          description={
            activeChannel
              ? `Courier connections for the "${activeChannel.code}" channel.`
              : 'Courier connections for the active channel.'
          }
        >
          {loading ? (
            <p className="text-muted-foreground text-sm">Loading couriers…</p>
          ) : loadError ? (
            <div className="space-y-3">
              <p className="text-destructive text-sm">{loadError}</p>
              <Button
                type="button"
                variant="outline"
                onClick={() => void load()}
              >
                Try again
              </Button>
            </div>
          ) : providers.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No courier providers are registered.
            </p>
          ) : (
            <div className="space-y-3">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Courier</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Connection</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {providers.map(provider => {
                    const connection = connectionFor(provider.code);
                    const configured = Boolean(connection?.configured);
                    return (
                      <TableRow key={provider.code}>
                        <TableCell>
                          <div className="font-medium">{provider.name}</div>
                          <div className="text-muted-foreground text-xs">
                            {provider.description}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={configured ? 'default' : 'secondary'}
                          >
                            {configured ? 'Connected' : 'Not configured'}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {configured
                            ? formatMetadata(connection?.metadata ?? [])
                            : '—'}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!canUpdate}
                              onClick={() =>
                                openProviderForm(
                                  provider,
                                  configured ? 'edit' : 'add',
                                )
                              }
                            >
                              {configured ? 'Edit' : 'Connect'}
                            </Button>
                            {configured && (
                              <Button
                                type="button"
                                variant="destructive"
                                size="sm"
                                disabled={
                                  !canUpdate ||
                                  removingProvider === provider.code
                                }
                                onClick={() => void removeCredentials(provider)}
                              >
                                {removingProvider === provider.code
                                  ? 'Deleting…'
                                  : 'Delete'}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              <p className="text-muted-foreground text-xs">
                Courier connections are stored per channel. Switch the channel
                above to connect the same courier for a different storefront.
              </p>
            </div>
          )}
        </PageBlock>
      </PageLayout>
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {dialogMode === 'edit' && dialogProvider
                ? `Edit ${dialogProvider.name} courier`
                : 'Add courier'}
            </DialogTitle>
            <DialogDescription>
              Choose a provider and save its credentials for this channel. The
              connection becomes available on placed orders in the order detail
              page.
            </DialogDescription>
          </DialogHeader>
          {providers.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No courier providers are registered.
            </p>
          ) : (
            <div className="space-y-4">
              <label className="block space-y-1 text-sm">
                Courier provider
                <select
                  className="border-input bg-background w-full rounded-md border px-3 py-2"
                  value={dialogProviderCode}
                  onChange={event =>
                    setDialogProviderCode(event.target.value)
                  }
                >
                  {providers.map(provider => {
                    const configured = Boolean(
                      connectionFor(provider.code)?.configured,
                    );
                    return (
                      <option key={provider.code} value={provider.code}>
                        {provider.name}
                        {configured ? ' — connected' : ''}
                      </option>
                    );
                  })}
                </select>
              </label>
              {dialogProvider && (
                <div className="space-y-1 text-sm">
                  <p className="text-muted-foreground">
                    {dialogProvider.description}
                  </p>
                  {dialogConnection?.configured && (
                    <p className="text-muted-foreground text-xs">
                      Currently connected ·{' '}
                      {formatMetadata(dialogConnection.metadata)}
                    </p>
                  )}
                </div>
              )}
              {dialogProvider && (
                <CourierCredentialsForm
                  key={`${dialogMode}-${dialogProvider.code}`}
                  provider={dialogProvider}
                  initialMetadata={dialogConnection?.metadata}
                  onCancel={() => setDialogOpen(false)}
                  onSaved={saved => {
                    setConnections(current =>
                      upsertConnection(current, saved),
                    );
                    setDialogOpen(false);
                  }}
                />
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function upsertConnection(
  connections: CourierConnectionStatus[],
  next: CourierConnectionStatus,
): CourierConnectionStatus[] {
  const exists = connections.some(
    connection => connection.providerCode === next.providerCode,
  );
  if (!exists) {
    return [...connections, next];
  }
  return connections.map(connection =>
    connection.providerCode === next.providerCode ? next : connection,
  );
}

function readActiveChannel(
  value: unknown,
): { id: string; code: string } | undefined {
  if (!isRecord(value) || !isRecord(value.activeChannel)) {
    return undefined;
  }
  const { id, code } = value.activeChannel;
  if (typeof id !== 'string' || typeof code !== 'string') {
    return undefined;
  }
  return { id, code };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
