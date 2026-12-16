import { gql } from 'graphql-tag';

export const courierAdminSchema = gql`
  type CourierCredentialField {
    name: String!
    label: String!
    type: String!
    required: Boolean!
    placeholder: String
    help: String
  }

  type CourierLocationLevel {
    key: String!
    label: String!
    parent: String
    required: Boolean!
  }

  type CourierProvider {
    code: String!
    name: String!
    description: String!
    credentialFields: [CourierCredentialField!]!
    locationLevels: [CourierLocationLevel!]!
  }

  type CourierMetadataEntry {
    key: String!
    value: String!
  }

  type CourierConnection {
    providerCode: String!
    configured: Boolean!
    metadata: [CourierMetadataEntry!]!
  }

  type CourierLocation {
    id: ID!
    name: String!
  }

  type CourierBookingStatus {
    state: String!
    trackingCode: String
    canClear: Boolean!
  }

  type CourierShipmentStatus {
    status: String!
    updatedAt: String
  }

  input CourierCredentialValueInput {
    name: String!
    value: String!
  }

  input SaveCourierCredentialsInput {
    providerCode: String!
    values: [CourierCredentialValueInput!]!
  }

  extend type Query {
    courierProviders: [CourierProvider!]!
    courierConnections: [CourierConnection!]!
    courierLocations(
      providerCode: String!
      level: String!
      parentId: ID
    ): [CourierLocation!]!
    courierBookingStatus(
      providerCode: String!
      orderId: ID!
    ): CourierBookingStatus!
    courierShipmentStatus(
      providerCode: String!
      orderId: ID!
    ): CourierShipmentStatus!
  }

  extend type Mutation {
    saveCourierCredentials(
      input: SaveCourierCredentialsInput!
    ): CourierConnection!
    removeCourierCredentials(providerCode: String!): CourierConnection!
    clearCourierBookingAttempt(
      providerCode: String!
      orderId: ID!
    ): CourierBookingStatus!
    releaseCourierBooking(
      providerCode: String!
      orderId: ID!
    ): CourierBookingStatus!
  }
`;
