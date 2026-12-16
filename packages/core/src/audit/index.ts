/** Every operation that is not a read: each call of one is a line, whatever its outcome. */
export const OPERATION_AUDIT_ACTIONS = [
  'create_draft',
  'update_draft',
  'update_section',
  'insert_section',
  'move_section',
  'delete_section',
  'update_fields',
  'publish',
  'unpublish',
  'move_entry',
  'schedule_unpublish',
  'create_changeset',
  'abandon_changeset',
  'activate_changeset',
  'rebase_changeset',
  'resolve_item',
  'port_change',
  'rollback_release',
  'preview_changeset',
  'preview_entry',
  'delete_entry',
  'restore_entry',
  'restore_revision',
  'approve_review',
  'request_review',
  'comment_review',
  'request_changes',
  'reject_review',
  'record_evidence',
  'update_site',
  'set_collection',
  'enable_content_versions',
  'create_content_version',
  'update_content_version',
  'set_content_version_alias',
  'delete_content_version',
  'restore_content_version',
  'set_menu',
  'delete_menu',
  'set_recipe',
  'delete_recipe',
  'set_layout',
  'create_site',
  'delete_site',
  'restore_site',
  'make_webhook_secret',
  'connect_analytics',
  'disconnect_analytics',
  'upload_asset',
  'request_upload',
  'complete_upload',
  'update_asset',
  'revoke_grant',
  'cancel_operation',
] as const

export const IDENTITY_AUDIT_ACTIONS = [
  'token.create',
  'preview.create',
  'token.revoke',
  'member.role',
  'member.remove',
  'member.anonymize',
  'invitation.create',
  'invitation.revoke',
  'invitation.renew',
  'invitation.accept',
  'session.sign_in',
  'session.sign_out',
  'session.end_all',
  'passkey.add',
  'passkey.remove',
  'passkey.rename',
  'account.rename',
  'app.allow',
  'app.revoke',
  'app.refresh_reused',
  'event.abandon',
  'event.retry',
  'entry.purge',
  'schedule.publish',
  'schedule.unpublish',
  'schedule.activate',
  'agent.create',
  'agent.remove',
  'grant.issue',
] as const

export const AUDIT_ACTIONS = [...OPERATION_AUDIT_ACTIONS, ...IDENTITY_AUDIT_ACTIONS] as const

export type AuditAction = (typeof AUDIT_ACTIONS)[number]

export const AUDIT_OUTCOMES = ['ok', 'denied', 'failed'] as const
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number]

export const AUDIT_ACTOR_KINDS = ['user', 'token', 'oauth_client', 'system'] as const
export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number]

export function isAuditAction(value: string): value is AuditAction {
  return (AUDIT_ACTIONS as readonly string[]).includes(value)
}
