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
  useDetailPage,
} from '@vendure/dashboard';
import { toast } from 'sonner';
import {
  createDeliveryAreaDocument,
  deliveryAreaDetailDocument,
  updateDeliveryAreaDocument,
} from './graphql';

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
            label="Charge"
            render={({ field }) => (
              <input
                className="border rounded px-3 py-2"
                type="number"
                min={0}
                value={typeof field.value === 'number' ? field.value : 0}
                onChange={event =>
                  field.onChange(Math.max(0, Number(event.target.value)))
                }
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
