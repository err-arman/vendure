import { gql } from 'graphql-tag';

export const deliveryAreaShopSchema = gql`
  type DeliveryAreaQuote {
    id: ID!
    name: String!
    description: String!
    price: Money!
    priceWithTax: Money!
  }

  type DeliveryAreaSnapshot {
    deliveryAreaId: ID
    name: String!
    price: Money!
    priceWithTax: Money!
    selectedAt: DateTime!
    frozenAt: DateTime
  }

  type DeliveryAreaNotFoundError implements ErrorResult {
    errorCode: ErrorCode!
    message: String!
  }

  type DeliveryAreaIneligibleError implements ErrorResult {
    errorCode: ErrorCode!
    message: String!
    reason: String
  }

  type DeliveryAreaConfigurationError implements ErrorResult {
    errorCode: ErrorCode!
    message: String!
  }

  input SetOrderDeliveryAreaInput {
    deliveryAreaId: ID!
  }

  union SetOrderDeliveryAreaResult =
      Order
    | DeliveryAreaNotFoundError
    | DeliveryAreaIneligibleError
    | DeliveryAreaConfigurationError
    | NoActiveOrderError
    | OrderModificationError
    | IneligibleShippingMethodError

  extend type Query {
    activeDeliveryAreas: [DeliveryAreaQuote!]!
  }

  extend type Mutation {
    setOrderDeliveryArea(input: SetOrderDeliveryAreaInput!): SetOrderDeliveryAreaResult!
  }

  extend type Order {
    deliveryArea: DeliveryAreaSnapshot
  }
`;
