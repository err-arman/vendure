import { Button, api } from '@vendure/dashboard';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  CourierConnectionStatus,
  CourierMetadataEntry,
  CourierProviderInfo,
  readCourierConnection,
} from './courier-data';
import { saveCourierCredentialsDocument } from './graphql';

interface CourierCredentialsFormProps {
  provider: CourierProviderInfo;
  initialMetadata?: CourierMetadataEntry[];
  onSaved: (status: CourierConnectionStatus) => void;
  onCancel?: () => void;
}

/**
 * Data-driven credential form.
 *
 * The fields come from `provider.credentialFields`, so a new courier only has
 * to declare which values it needs. Vendure never returns saved secrets, so
 * editing requires re-entering secret fields; non-secret metadata values such
 * as the Pathao store ID are prefilled.
 */
export function CourierCredentialsForm({
  provider,
  initialMetadata,
  onSaved,
  onCancel,
}: CourierCredentialsFormProps) {
  const [values, setValues] = useState<Record<string, string>>(
    () => initialValues(provider, initialMetadata),
  );
  const [storeName, setStoreName] = useState(
    () =>
      initialMetadata?.find(entry => entry.key === 'storeName')?.value ?? '',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const canSave =
    !saving &&
    Boolean(storeName.trim()) &&
    provider.credentialFields.every(field => {
      if (!field.required) {
        return true;
      }
      return Boolean((values[field.name] ?? '').trim());
    });

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const result: unknown = await api.mutate(
        saveCourierCredentialsDocument,
        {
          input: {
            providerCode: provider.code,
            values: [
              { name: 'storeName', value: storeName.trim() },
              ...provider.credentialFields.map(field => ({
                name: field.name,
                value: values[field.name] ?? '',
              })),
            ],
          },
        },
      );
      toast.success(`${provider.name} courier connected`);
      onSaved(readCourierConnection(result, 'saveCourierCredentials'));
    } catch (saveError) {
      const message =
        saveError instanceof Error
          ? saveError.message
          : `Could not save ${provider.name} credentials`;
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <label className="block space-y-1 text-sm">
        Store name <span className="text-destructive">*</span>
        <input
          className="border-input bg-background w-full rounded-md border px-3 py-2"
          type="text"
          autoComplete="off"
          placeholder="e.g. Main Dhaka Store"
          value={storeName}
          onChange={event => setStoreName(event.target.value)}
        />
        <span className="text-muted-foreground block text-xs">
          This label appears in courier settings and order booking.
        </span>
      </label>
      <div className="grid gap-3 md:grid-cols-2">
        {provider.credentialFields.map(field => (
          <label key={field.name} className="space-y-1 text-sm">
            <span>
              {field.label}
              {field.required && (
                <span className="text-destructive"> *</span>
              )}
            </span>
            <input
              className="border-input bg-background w-full rounded-md border px-3 py-2"
              type={
                field.type === 'password'
                  ? 'password'
                  : field.type === 'number'
                    ? 'number'
                    : 'text'
              }
              autoComplete={
                field.type === 'password' ? 'new-password' : 'off'
              }
              placeholder={field.placeholder ?? undefined}
              value={values[field.name] ?? ''}
              onChange={event =>
                setValues(current => ({
                  ...current,
                  [field.name]: event.target.value,
                }))
              }
            />
            {field.help && (
              <span className="text-muted-foreground block text-xs">
                {field.help}
              </span>
            )}
          </label>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">
        Secret values are stored encrypted and are never shown again.
        Re-enter them to update this connection.
      </p>
      {!!error && <p className="text-destructive text-sm">{error}</p>}
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={onCancel}
          >
            Cancel
          </Button>
        )}
        <Button type="button" disabled={!canSave} onClick={() => void save()}>
          {saving ? 'Saving…' : `Save ${provider.name} credentials`}
        </Button>
      </div>
    </div>
  );
}

function initialValues(
  provider: CourierProviderInfo,
  metadata?: CourierMetadataEntry[],
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of provider.credentialFields) {
    values[field.name] = '';
  }
  for (const entry of metadata ?? []) {
    if (entry.key in values) {
      values[entry.key] = entry.value;
    }
  }
  return values;
}
