/**
 * Every server action of the panel and how the MCP server does the same
 * (docs/product.md: what the panel does, the MCP does too). A test reads the
 * actions in src/actions and fails when one is missing here, when a tool
 * named here does not exist, or when a line names an action that is gone, so
 * a new button cannot ship without its tool or a reason.
 *
 *   ['tool', ...]   the MCP tools that do it
 *   { panel }       it takes a secret: the MCP gives the panel page
 *                   (panel_page) where the person pastes it, never the chat
 *   { none }        left out on purpose, and why
 */
export type Parity = readonly string[] | { panel: string } | { none: string }

const SIGN_IN = { none: 'Signing in, out or up is the person in a browser, not a token.' }
const OWN_ACCOUNT = {
  none: "The person's own account (password, second step, passkeys, language): never through a token.",
}
const TOKENS = {
  none: 'A token that makes tokens or approves apps would be a way to more access than it was given.',
}
const PEOPLE = {
  none: 'Members and invitations: a leaked token must not create a lasting account. organization lists them and panel_page gives the page.',
}
const SECRET = { panel: 'Takes a key or password: panel_page gives the page where it is pasted.' }
const SCREEN = { none: 'Only changes what this screen shows to this person.' }
const PUBLIC = {
  none: 'A public page for visitors (status page subscriptions), not the organization.',
}

export const PANEL_ACTIONS: Record<string, Parity> = {
  // accounts
  saveAccountPartsAction: ['set_account_parts'],
  renameAccountAction: ['rename_cost_connection', 'rename_money_connection'],
  accountKeyAction: SECRET,
  removeAccountAction: ['remove_cost_connection', 'remove_money_connection'],
  accountBillAction: ['update_fixed_cost'],
  // ai
  saveAiSettingsAction: ['set_ai_settings'],
  deleteAiSettingsAction: ['delete_ai_settings'],
  testAiSettingsAction: ['test_ai_settings'],
  explainEmergencyAction: ['explain_emergency'],
  // alerts
  saveRuleAction: ['set_alert_rule'],
  saveRunbookAction: ['set_alert_rule'],
  saveServiceWatchAction: ['set_service_watch'],
  saveSummaryAction: ['set_daily_summary'],
  onItAction: ['take_emergencies'],
  // api-tokens
  createApiTokenAction: TOKENS,
  revokeApiTokenAction: TOKENS,
  // area-sources, areas
  startAreaAction: ['create_source'],
  adoptSourceAction: ['use_source_for_area'],
  dismissAreaAction: ['set_area'],
  restoreAreaAction: ['set_area'],
  // auth
  setupAction: { none: 'The first account of an install, before any token exists.' },
  signInAction: SIGN_IN,
  verifySignInCodeAction: SIGN_IN,
  socialSignInAction: SIGN_IN,
  signOutAction: SIGN_IN,
  switchOrgAction: { none: 'A token belongs to one organization.' },
  // backups
  saveBackupScheduleAction: ['set_backup_schedule'],
  saveBackupTargetAction: {
    panel: 'Takes the bucket keys: panel_page backups gives the page; backups shows where they go.',
  },
  // channels
  saveChannelAction: ['update_channel'],
  deleteChannelAction: ['delete_channel'],
  testChannelAction: ['test_channel'],
  findTelegramChatsAction: {
    none: 'Reads chats with the bot token typed in the form, before saving.',
  },
  // charts and notes
  addChartNoteAction: ['add_chart_note'],
  deleteChartNoteAction: ['delete_chart_note'],
  saveChartAction: ['save_chart'],
  deleteChartAction: ['delete_chart'],
  moveChartAction: ['move_chart'],
  // chat-links
  linkChatAction: {
    none: "Links the person's own chat account through a signed link sent to them.",
  },
  unlinkChatAction: { none: "The person's own chat account, from their profile." },
  // comments
  addIssueCommentAction: ['add_comment'],
  deleteIssueCommentAction: ['delete_comment'],
  // costs
  testCostKeyAction: SECRET,
  connectCostAction: SECRET,
  shareCostAction: ['share_cost'],
  updateCostKeyAction: SECRET,
  updateFixedCostAction: ['add_fixed_cost', 'update_fixed_cost'],
  stopCostAction: ['stop_cost_connection'],
  costBudgetAction: ['set_cost_budget'],
  // deploys
  connectDeploysAction: ['connect_deploys'],
  setDeploySecretAction: SECRET,
  setDeployProductAction: ['set_deploy_target_product'],
  removeDeploysAction: ['remove_deploy_connection'],
  // emergencies
  takeEmergenciesAction: ['take_emergencies'],
  addNoteAction: ['add_emergency_note'],
  closeEmergencyAction: ['close_emergency'],
  openIncidentAction: ['open_incident'],
  // error-sources
  addErrorSourceAction: ['create_source'],
  addErrorsToSourceAction: ['use_source_for_area'],
  // event-alerts, metric-alerts
  saveEventAlertAction: ['save_event_alert'],
  deleteEventAlertAction: ['delete_event_alert'],
  saveMetricAlertAction: ['save_metric_alert'],
  deleteMetricAlertAction: ['delete_metric_alert'],
  // expenses
  saveExpenseAction: ['add_expense', 'update_expense'],
  deleteExpenseAction: ['delete_expense'],
  saveTaxRatesAction: ['set_tax_rate'],
  saveCardAction: ['save_card'],
  deleteCardAction: ['delete_card'],
  // email (Resend, Postmark, SES)
  connectEmailAction: ['connect_email'],
  setEmailSecretAction: SECRET,
  setEmailProductAction: ['set_email_sender'],
  setEmailSelectorAction: ['set_email_sender'],
  removeEmailAction: ['remove_email_connection'],
  // emergency actions
  saveActionFormAction: ['save_action'],
  deleteActionFormAction: ['delete_action'],
  runActionFormAction: ['run_action'],
  // export-destinations
  saveExportDestinationAction: SECRET,
  backfillExportDestinationAction: ['update_export'],
  toggleExportDestinationAction: ['update_export'],
  deleteExportDestinationAction: ['delete_export'],
  testExportDestinationAction: ['test_export'],
  // get-started
  hideGetStartedAction: SCREEN,
  // groups
  createGroupAction: ['create_group'],
  updateGroupAction: ['update_group'],
  deleteGroupAction: ['delete_group'],
  // infra
  connectInfraAction: SECRET,
  updateInfraKeyAction: SECRET,
  setInfraProductAction: ['set_container_product'],
  removeInfraAction: ['remove_infra_connection'],
  // ingest-limits
  setItemQuotaAction: ['set_item_quota'],
  setSourceRateLimitAction: ['update_source'],
  setSourceRulesAction: ['update_source'],
  dropLogPatternAction: ['update_source'],
  // invitations, members
  inviteAction: PEOPLE,
  cancelInvitationAction: PEOPLE,
  signUpInvitedAction: SIGN_IN,
  acceptInvitationAction: SIGN_IN,
  setAccessAction: PEOPLE,
  changeRoleAction: PEOPLE,
  removeMemberAction: PEOPLE,
  // issues
  issueAction: ['update_issue'],
  // locale
  setLocaleAction: OWN_ACCOUNT,
  // logs
  addLogSourceAction: ['create_source'],
  addLogsToSourceAction: ['use_source_for_area'],
  saveLogRetentionAction: ['set_data_kept'],
  saveLogSearchAction: ['save_log_search'],
  deleteLogSearchAction: ['delete_log_search'],
  // maintenance
  saveMaintenanceAction: ['save_maintenance'],
  endMaintenanceAction: ['end_maintenance'],
  deleteMaintenanceAction: ['delete_maintenance'],
  // money
  testMoneyKeyAction: SECRET,
  connectMoneyAction: SECRET,
  addMoneyWebhookAction: SECRET,
  serveMoneyAction: ['use_money_connection'],
  updateMoneyKeysAction: SECRET,
  stopMoneyAction: ['stop_money_connection'],
  // monitors
  createMonitorAction: ['create_monitor'],
  updateMonitorAction: ['update_monitor'],
  checkNowAction: ['check_url'],
  pauseMonitorAction: ['update_monitor'],
  dismissSameServerAction: SCREEN,
  deleteMonitorAction: ['delete_monitor'],
  statusPartsAction: ['check_url'],
  // notifications
  savePersonNotificationsAction: ['set_my_notifications'],
  // oauth
  approveAppAction: TOKENS,
  denyAppAction: TOKENS,
  // oncall
  saveScheduleAction: ['save_schedule'],
  deleteScheduleAction: ['delete_schedule'],
  addOverrideAction: ['add_override'],
  deleteOverrideAction: ['delete_override'],
  savePolicyAction: ['save_escalation_policy'],
  deletePolicyAction: ['delete_escalation_policy'],
  newCalendarFeedAction: { none: "The person's own calendar address, a secret link shown once." },
  stopCalendarFeedAction: { none: "The person's own calendar address, from their profile." },
  // organization
  renameOrgAction: ['rename_organization'],
  saveRegionAction: ['set_region'],
  deleteOrgAction: { none: 'Deleting the organization: only the owner, in the panel.' },
  createOrgAction: { none: 'A token belongs to one organization.' },
  renameMeAction: OWN_ACCOUNT,
  changePasswordAction: OWN_ACCOUNT,
  signOutSessionAction: OWN_ACCOUNT,
  signOutOtherSessionsAction: OWN_ACCOUNT,
  // overview-cards
  saveOverviewCardsAction: ['set_overview_cards'],
  // passkeys
  deletePasskeyAction: OWN_ACCOUNT,
  // play, search-console
  connectPlayAction: SECRET,
  updatePlayAction: SECRET,
  connectSearchConsoleAction: SECRET,
  updateSearchConsoleAction: SECRET,
  // postmortems
  savePostmortemAction: ['save_postmortem'],
  draftPostmortemAction: ['draft_postmortem'],
  // privacy
  deletePersonAction: ['delete_person'],
  // projects
  createProjectAction: ['create_product'],
  updateProjectAction: ['rename_product'],
  deleteProjectAction: ['delete_product'],
  // retention
  saveRetentionAction: ['set_data_kept'],
  // security
  setFindingAcceptedAction: ['accept_finding'],
  setSeoFindingAcceptedAction: ['set_seo_finding_aside'],
  setSubdomainsAction: ['set_subdomains'],
  domainProofAction: ['prove_domain'],
  setLoginEventAction: ['set_login_event'],
  addCodeHostAction: SECRET,
  removeCodeHostAction: ['remove_code_host'],
  setCodeReposAction: ['set_repositories'],
  // sla
  setSloAction: ['set_slo'],
  // source-maps
  createSourceMapTokenAction: TOKENS,
  deleteSourceMapAction: ['delete_source_map'],
  // sources
  addSourceAction: ['create_source'],
  updateSourceAction: ['update_source'],
  rotateKeyAction: ['rotate_key'],
  stopOldKeyAction: ['stop_old_key'],
  deleteSourceAction: ['delete_source'],
  browserAddressAction: ['set_browser_address'],
  // sso
  saveSsoAction: { panel: 'Takes the provider secret; the sso tool reads it and gives the page.' },
  verifySsoAction: ['verify_sso_domains'],
  deleteSsoAction: {
    none: 'Turning single sign-on off can lock people out: an owner or admin, in the panel.',
  },
  ssoSignInAction: SIGN_IN,
  saveSsoGroupSettingsAction: {
    none: 'Group rules decide who gets an account and what they see: the sso tool reads them.',
  },
  saveSsoGroupRuleAction: {
    none: 'Group rules decide who gets an account and what they see: the sso tool reads them.',
  },
  deleteSsoGroupRuleAction: {
    none: 'Group rules decide who gets an account and what they see: the sso tool reads them.',
  },
  makeScimTokenAction: TOKENS,
  stopScimTokenAction: {
    none: 'The SCIM token adds and removes people: an owner or admin, in the panel.',
  },
  // status-pages
  createStatusPageAction: ['save_status_page'],
  saveStatusPageAction: ['save_status_page'],
  saveStatusComponentsAction: ['save_status_page'],
  deleteStatusPageAction: ['delete_status_page'],
  createStatusIncidentAction: ['post_status_update'],
  addStatusUpdateAction: ['post_status_update'],
  deleteStatusIncidentAction: ['delete_status_incident'],
  saveStatusEmailChannelAction: ['save_status_page'],
  deleteStatusSubscriberAction: ['delete_status_subscriber'],
  // status-subscribe
  subscribeStatusAction: PUBLIC,
  confirmSubscriptionAction: PUBLIC,
  leaveSubscriptionAction: PUBLIC,
  // stores
  connectStoreAction: SECRET,
  updateStoreKeyAction: SECRET,
  setStoreAppProductAction: ['set_store_app_product', 'set_play_app_product'],
  removeStoreAction: ['remove_store_connection'],
  // trackers
  connectTrackerAction: ['connect_issue_tracker'],
  removeTrackerAction: ['remove_issue_tracker'],
  openExternalIssueAction: ['open_tracker_issue'],
  // traffic
  addTrafficSourceAction: ['create_source'],
  addTrafficToSourceAction: ['use_source_for_area'],
  setVisitorModeAction: ['set_visitor_mode'],
  saveGoalAction: ['save_goal'],
  deleteGoalAction: ['delete_goal'],
  deleteTrafficImportAction: ['delete_traffic_import'],
  // tv
  createTvLinkAction: { panel: 'A TV link is a secret address: panel_page gives the page.' },
  stopTvLinkAction: { panel: 'Goes with the TV link, on the same page.' },
  // two-factor, two-step
  startTwoFactorAction: OWN_ACCOUNT,
  confirmTwoFactorAction: OWN_ACCOUNT,
  disableTwoFactorAction: OWN_ACCOUNT,
  newBackupCodesAction: OWN_ACCOUNT,
  requireTwoStepAction: {
    none: 'Requiring a second step for everyone: only an owner who has one, in the panel.',
  },
  resetTwoStepAction: { none: "Resetting someone's second step: only an owner, in the panel." },
  // uptime-locations
  createUptimeLocationAction: {
    panel: 'Makes a probe token shown once: panel_page gives the page.',
  },
  deleteUptimeLocationAction: ['delete_uptime_location'],
  // usage-prices
  saveUsagePriceAction: ['set_usage_price'],
  deleteUsagePriceAction: ['delete_usage_price'],
  // usage
  addUsageSourceAction: ['create_source'],
  addUsageToSourceAction: ['use_source_for_area'],
  saveKeyEventsAction: ['set_key_event'],
  saveSignupEventAction: ['set_signup_event'],
  saveFunnelAction: ['save_funnel'],
  deleteFunnelAction: ['delete_funnel'],
  setPersonProfilesAction: ['set_person_profiles'],
  saveActivationAction: ['set_activation'],
  saveSegmentAction: ['save_segment'],
  deleteSegmentAction: ['delete_segment'],
  saveNorthStarAction: ['set_north_star'],
  setClickCaptureAction: ['set_click_capture'],
  saveSurveyAction: ['save_survey'],
  setSurveyActiveAction: ['save_survey'],
  deleteSurveyAction: ['delete_survey'],
  // watcher
  saveWatcherAction: SECRET,
  removeWatcherAction: { panel: 'Goes with the watcher, on the same page.' },
}
