import { CrudPermissionDefinition } from '@vendure/core';

/**
 * CrudPermissionDefinition('CourierSettings') creates:
 * CreateCourierSettings, ReadCourierSettings, UpdateCourierSettings,
 * DeleteCourierSettings.
 *
 * This is provider-agnostic, so RedX/Steadfast do not need their own
 * permission definitions.
 */
export const courierSettingsPermission = new CrudPermissionDefinition(
  'CourierSettings',
);
