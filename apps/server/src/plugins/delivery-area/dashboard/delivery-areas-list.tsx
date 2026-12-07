import {
  ActionBarItem,
  Button,
  DetailPageButton,
  ListPage,
  useMutation,
  api,
} from '@vendure/dashboard';
import { PlusIcon, WrenchIcon } from 'lucide-react';
import { toast } from 'sonner';
import {
  deleteDeliveryAreaDocument,
  deliveryAreaListDocument,
  repairDeliveryShippingMethodDocument,
} from './graphql';

export function DeliveryAreasList({ route }: { route: any }) {
  const repairMutation = useMutation({
    mutationFn: () => api.mutate(repairDeliveryShippingMethodDocument, {}),
  });

  return (
    <ListPage
      pageId="delivery-area-list"
      route={route}
      title="Delivery Areas"
      listQuery={deliveryAreaListDocument}
      deleteMutation={deleteDeliveryAreaDocument}
      defaultVisibility={{
        name: true,
        price: true,
        enabled: true,
        isAvailable: true,
        sortOrder: true,
      }}
      onSearchTermChange={term => ({ name: { contains: term } })}
      customizeColumns={{
        name: {
          cell: ({ row }) => (
            <DetailPageButton id={row.original.id} label={row.original.name} />
          ),
        },
      }}
    >
      <ActionBarItem itemId="repair-method" requiresPermission={['UpdateDeliveryArea']}>
        <Button
          variant="outline"
          disabled={repairMutation.isPending}
          onClick={async () => {
            try {
              await repairMutation.mutateAsync();
              toast.success('Delivery shipping method repaired');
            } catch (error) {
              toast.error(error instanceof Error ? error.message : 'Repair failed');
            }
          }}
        >
          <WrenchIcon className="mr-2 h-4 w-4" />
          Repair delivery method
        </Button>
      </ActionBarItem>
      <ActionBarItem itemId="create-button" requiresPermission={['CreateDeliveryArea']}>
        <Button onClick={() => window.location.assign('/dashboard/delivery-areas/new')}>
          <PlusIcon className="mr-2 h-4 w-4" />
          New Delivery Area
        </Button>
      </ActionBarItem>
    </ListPage>
  );
}
