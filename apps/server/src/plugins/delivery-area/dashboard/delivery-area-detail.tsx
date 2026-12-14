import { useEffect, useRef, useState } from 'react';
import {
  Button,
  FormFieldWrapper,
  Page,
  PageActionBar,
  PageBlock,
  PageLayout,
  PageTitle,
  TextareaInput,
  TranslatableFormFieldWrapper,
  useLocalFormat,
  useDetailPage,
} from '@vendure/dashboard';
import { toast } from 'sonner';
import {
  createDeliveryAreaDocument,
  deliveryAreaDetailDocument,
  updateDeliveryAreaDocument,
} from './graphql';

function ChargeInput({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const { toMajorUnits, toMinorUnits } = useLocalFormat();
  const minorUnitsPerMajorUnit = toMinorUnits(1);
  const precision = Math.round(Math.log10(minorUnitsPerMajorUnit));
  const [displayValue, setDisplayValue] = useState(() =>
    toMajorUnits(value).toFixed(precision),
  );
  const isFocused = useRef(false);

  useEffect(() => {
    if (!isFocused.current) {
      setDisplayValue(toMajorUnits(value).toFixed(precision));
    }
  }, [precision, toMajorUnits, value]);

  return (
    <input
      className="border rounded px-3 py-2"
      type="number"
      min={0}
      step={1 / minorUnitsPerMajorUnit}
      value={displayValue}
      onFocus={() => {
        isFocused.current = true;
      }}
      onChange={event => {
        const inputValue = event.target.value;
        setDisplayValue(inputValue);
        const amount = Number(inputValue);
        if (inputValue === '') {
          onChange(0);
        } else if (Number.isFinite(amount)) {
          onChange(toMinorUnits(amount));
        }
      }}
      onBlur={() => {
        isFocused.current = false;
        const amount = Number(displayValue);
        const minorValue = displayValue === '' ? 0 : toMinorUnits(amount);
        onChange(minorValue);
        setDisplayValue(toMajorUnits(minorValue).toFixed(precision));
      }}
    />
  );
}

export function DeliveryAreaDetail({ route }: { route: any }) {
  const id = typeof window === 'undefined'
    ? 'new'
    : window.location.pathname.split('/').filter(Boolean).pop() ?? 'new';
  const creatingNewEntity = id === 'new';
  const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
    pageId: 'delivery-area-detail',
    queryDocument: deliveryAreaDetailDocument,
    createDocument: createDeliveryAreaDocument,
    updateDocument: updateDeliveryAreaDocument,
    setValuesForUpdate: entity => ({
      id: entity.id,
      enabled: entity.enabled,
      price: entity.price,
      sortOrder: entity.sortOrder,
      translations: entity.translations.map((translation: any) => ({
        id: translation.id,
        languageCode: translation.languageCode,
        name: translation.name,
        description: translation.description,
      })),
      prices: entity.prices,
    }),
    params: { id },
    onSuccess: () => {
      toast.success(creatingNewEntity ? 'Delivery area created' : 'Delivery area updated');
      resetForm();
    },
  });

  return (
    <Page pageId="delivery-area-detail" form={form} submitHandler={submitHandler} entity={entity}>
      <PageTitle>{creatingNewEntity ? 'New Delivery Area' : (entity?.name ?? '')}</PageTitle>
      <PageActionBar>
        <Button type="submit" disabled={!form.formState.isDirty || !form.formState.isValid || isPending}>
          {creatingNewEntity ? 'Create' : 'Update'}
        </Button>
      </PageActionBar>
      <PageLayout>
        <PageBlock column="main" blockId="delivery-area-main">
          <TranslatableFormFieldWrapper
            control={form.control}
            name="name"
            label="Name"
            render={({ field }) => (
              <input
                className="border rounded px-3 py-2"
                value={typeof field.value === 'string' ? field.value : ''}
                onChange={event => field.onChange(event.target.value)}
              />
            )}
          />
          <TranslatableFormFieldWrapper
            control={form.control}
            name="description"
            label="Description"
            render={({ field }) => <TextareaInput {...field} />}
          />
          <FormFieldWrapper
            control={form.control}
            name="price"
            label="Charge (major currency units)"
            render={({ field }) => (
              <ChargeInput
                value={Number(field.value) || 0}
                onChange={field.onChange}
              />
            )}
          />
          <FormFieldWrapper
            control={form.control}
            name="sortOrder"
            label="Sort order"
            render={({ field }) => (
              <input
                className="border rounded px-3 py-2"
                type="number"
                min={0}
                value={field.value ?? 0}
                onChange={event => field.onChange(Number(event.target.value))}
              />
            )}
          />
          <FormFieldWrapper
            control={form.control}
            name="enabled"
            label="Enabled"
            render={({ field }) => (
              <input
                type="checkbox"
                checked={Boolean(field.value)}
                onChange={event => field.onChange(event.target.checked)}
              />
            )}
          />
        </PageBlock>
      </PageLayout>
    </Page>
  );
}
