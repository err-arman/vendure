import { Card, CardContent, CardHeader, CardTitle } from '@vendure/dashboard';

export function OrderDeliveryBlock({ context }: { context: any }) {
  const entity = context.entity;
  const snapshot = entity?.deliveryArea;
  if (!snapshot) {
    return null;
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Delivery Area</CardTitle>
      </CardHeader>
      <CardContent className="space-y-1 text-sm">
        <p className="font-medium">{snapshot.name}</p>
        <p>Area ID: {snapshot.deliveryAreaId ?? 'N/A'}</p>
        <p>Selected: {new Date(snapshot.selectedAt).toLocaleString()}</p>
        {snapshot.frozenAt && (
          <p>Frozen: {new Date(snapshot.frozenAt).toLocaleString()}</p>
        )}
      </CardContent>
    </Card>
  );
}
