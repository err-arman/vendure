import { graphql } from '@/gql';

export const courierProvidersDocument = graphql(`
  query CourierProviders {
    courierProviders {
      code
      name
      description
      credentialFields {
        name
        label
        type
        required
        placeholder
        help
      }
      locationLevels {
        key
        label
        parent
        required
      }
    }
  }
`);

export const courierConnectionsDocument = graphql(`
  query CourierConnections {
    courierConnections {
      providerCode
      configured
      metadata {
        key
        value
      }
    }
  }
`);

export const saveCourierCredentialsDocument = graphql(`
  mutation SaveCourierCredentials($input: SaveCourierCredentialsInput!) {
    saveCourierCredentials(input: $input) {
      providerCode
      configured
      metadata {
        key
        value
      }
    }
  }
`);

export const removeCourierCredentialsDocument = graphql(`
  mutation RemoveCourierCredentials($providerCode: String!) {
    removeCourierCredentials(providerCode: $providerCode) {
      providerCode
      configured
      metadata {
        key
        value
      }
    }
  }
`);

export const courierLocationsDocument = graphql(`
  query CourierLocations(
    $providerCode: String!
    $level: String!
    $parentId: ID
  ) {
    courierLocations(
      providerCode: $providerCode
      level: $level
      parentId: $parentId
    ) {
      id
      name
    }
  }
`);

export const courierBookingStatusDocument = graphql(`
  query CourierBookingStatus($providerCode: String!, $orderId: ID!) {
    courierBookingStatus(providerCode: $providerCode, orderId: $orderId) {
      state
      trackingCode
      canClear
    }
  }
`);

export const courierShipmentStatusDocument = graphql(`
  query CourierShipmentStatus($providerCode: String!, $orderId: ID!) {
    courierShipmentStatus(providerCode: $providerCode, orderId: $orderId) {
      status
      updatedAt
    }
  }
`);

export const clearCourierBookingAttemptDocument = graphql(`
  mutation ClearCourierBookingAttempt(
    $providerCode: String!
    $orderId: ID!
  ) {
    clearCourierBookingAttempt(
      providerCode: $providerCode
      orderId: $orderId
    ) {
      state
      trackingCode
      canClear
    }
  }
`);

export const releaseCourierBookingDocument = graphql(`
  mutation ReleaseCourierBooking(
    $providerCode: String!
    $orderId: ID!
  ) {
    releaseCourierBooking(
      providerCode: $providerCode
      orderId: $orderId
    ) {
      state
      trackingCode
      canClear
    }
  }
`);

export const fulfillCourierOrderDocument = graphql(`
  mutation FulfillCourierOrder($input: FulfillOrderInput!) {
    addFulfillmentToOrder(input: $input) {
      __typename
      ... on Fulfillment {
        id
        method
        trackingCode
      }
      ... on ErrorResult {
        errorCode
        message
      }
    }
  }
`);
