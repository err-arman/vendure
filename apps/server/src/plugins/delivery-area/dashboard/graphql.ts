import { graphql } from '@/gql';

export const deliveryAreaListDocument = graphql(`
  query DeliveryAreaList($options: DeliveryAreaListOptions) {
    deliveryAreas(options: $options) {
      items {
        id
        name
        description
        price
        enabled
        sortOrder
        isAvailable
        deletedAt
        updatedAt
      }
      totalItems
    }
  }
`);

export const deliveryAreaDetailDocument = graphql(`
  query DeliveryAreaDetail($id: ID!) {
    deliveryArea(id: $id) {
      id
      name
      description
      price
      enabled
      sortOrder
      deletedAt
      translations {
        id
        languageCode
        name
        description
      }
      prices {
        currencyCode
        price
      }
    }
  }
`);

export const createDeliveryAreaDocument = graphql(`
  mutation CreateDeliveryArea($input: CreateDeliveryAreaInput!) {
    createDeliveryArea(input: $input) {
      id
      name
    }
  }
`);

export const updateDeliveryAreaDocument = graphql(`
  mutation UpdateDeliveryArea($input: UpdateDeliveryAreaInput!) {
    updateDeliveryArea(input: $input) {
      id
      name
    }
  }
`);

export const deleteDeliveryAreaDocument = graphql(`
  mutation DeleteDeliveryArea($id: ID!) {
    deleteDeliveryArea(id: $id) {
      result
      message
    }
  }
`);

export const repairDeliveryShippingMethodDocument = graphql(`
  mutation RepairDeliveryShippingMethod {
    repairDeliveryShippingMethod
  }
`);
