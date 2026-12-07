import { gql } from 'graphql-tag';

export const deliveryAreaAdminSchema = gql`
  input DeliveryAreaPriceInput {
    currencyCode: CurrencyCode!
    price: Money!
  }

  type DeliveryAreaPriceQuote {
    currencyCode: CurrencyCode!
    price: Money!
  }

  type DeliveryArea implements Node {
    id: ID!
    createdAt: DateTime!
    updatedAt: DateTime!
    name: String!
    description: String!
    price: Money!
    priceWithTax: Money!
    enabled: Boolean!
    sortOrder: Int!
    deletedAt: DateTime
    isAvailable: Boolean!
    activeOrderCount: Int!
    translations: [DeliveryAreaTranslation!]!
    prices: [DeliveryAreaPriceQuote!]!
  }

  type DeliveryAreaTranslation {
    id: ID!
    createdAt: DateTime!
    updatedAt: DateTime!
    languageCode: LanguageCode!
    name: String!
    description: String!
  }

  type DeliveryAreaList implements PaginatedList {
    items: [DeliveryArea!]!
    totalItems: Int!
  }

  input DeliveryAreaListOptions

  input DeliveryAreaTranslationInput {
    id: ID
    languageCode: LanguageCode!
    name: String!
    description: String
  }

  input CreateDeliveryAreaInput {
    enabled: Boolean
    price: Money!
    sortOrder: Int
    translations: [DeliveryAreaTranslationInput!]!
    prices: [DeliveryAreaPriceInput!]
  }

  input UpdateDeliveryAreaInput {
    id: ID!
    enabled: Boolean
    price: Money
    sortOrder: Int
    translations: [DeliveryAreaTranslationInput!]
    prices: [DeliveryAreaPriceInput!]
  }

  extend type Query {
    deliveryAreas(options: DeliveryAreaListOptions, includeArchived: Boolean): DeliveryAreaList!
    deliveryArea(id: ID!): DeliveryArea
  }

  extend type Mutation {
    createDeliveryArea(input: CreateDeliveryAreaInput!): DeliveryArea!
    updateDeliveryArea(input: UpdateDeliveryAreaInput!): DeliveryArea!
    deleteDeliveryArea(id: ID!): DeletionResponse!
    repairDeliveryShippingMethod: Boolean!
  }

  type DeliveryAreaSnapshot {
    deliveryAreaId: ID
    name: String!
    price: Money!
    priceWithTax: Money!
    selectedAt: DateTime!
    frozenAt: DateTime
  }

  extend type Order {
    deliveryArea: DeliveryAreaSnapshot
  }
`;
