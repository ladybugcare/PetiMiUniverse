export { default as hubTheme, hubPrimaryHover } from './theme/hubTheme';
export type { HubTheme } from './theme/hubTheme';
export { default as HubLayout } from './components/HubLayout';
export { default as HubChrome } from './components/HubChrome';
export { AlertProvider, useAlert } from './components/AlertProvider';
export type { ShowSuccessToastOptions } from './components/AlertProvider';
export { HubToastRegion, HubToast } from './components/HubToast';
export type { HubToastItemData, HubToastRegionProps } from './components/HubToast';
export { HubCancelButton } from './components/HubCancelButton';
export type { HubCancelButtonProps } from './components/HubCancelButton';
export { HubLoading, HubRefreshingBanner } from './components/HubLoading';
export type { HubLoadingProps, HubLoadingVariant, HubLoadingSize } from './components/HubLoading';
export { useKeepContentLoad } from './hooks/useKeepContentLoad';
export { HubCheckbox } from './components/HubCheckbox';
export type { HubCheckboxProps } from './components/HubCheckbox';
export { HubTabs } from './components/HubTabs';
export type { HubTabsProps, HubTabItem, HubTabNavItem, HubTabButtonItem } from './components/HubTabs';
export { HubSearchableCombobox } from './components/HubSearchableCombobox';
export type { HubComboboxOption } from './components/HubSearchableCombobox';
export { HubMultiSelectCombobox } from './components/HubMultiSelectCombobox';
export { HubDateField } from './components/HubDateField';
export type { HubDateFieldProps } from './components/HubDateField';
export { HubTimeField } from './components/HubTimeField';
export type { HubTimeFieldProps } from './components/HubTimeField';
export { HubBrDateInput } from './components/HubBrDateInput';
export type { HubBrDateInputProps } from './components/HubBrDateInput';
export { HubBrPhoneInput } from './components/HubBrPhoneInput';
export type { HubBrPhoneInputProps } from './components/HubBrPhoneInput';
export { HubBrTaxIdInput } from './components/HubBrTaxIdInput';
export type { HubBrTaxIdInputProps } from './components/HubBrTaxIdInput';
export { HubDesignSystemShowcase } from './design-system/HubDesignSystemShowcase';
export { HubModal } from './components/HubModal';
export type { HubModalProps, HubModalSize } from './components/HubModal';
export { HubSidePanel } from './components/HubSidePanel';
export type { HubSidePanelProps } from './components/HubSidePanel';
export { HubBottomSheet } from './components/HubBottomSheet';
export type { HubBottomSheetProps } from './components/HubBottomSheet';
export { setHubUiConfig, getVetWebUrl } from './config';
export { hubAgendaApi } from './api/hubAgendaApi';
export { hubAppointmentsApi } from './api/hubAppointmentsApi';
export type { HubAppointmentsServiceGroupStat } from './api/hubAppointmentsApi';
export type {
  HubAppointment,
  HubAgendaCalendarBlock,
  HubAppointmentServiceLine,
  HubAppointmentRecurrenceRule,
  CreateHubAppointmentPayload,
  PatchHubAppointmentPayload,
  CreatePickupRouteBlock,
  CreateExtraBlock,
} from './api/hubAgendaApi';
export { hubGuardiansApi } from './api/hubGuardiansApi';
export type {
  HubGuardian,
  HubGuardianPet,
  HubGuardianStats,
  HubClientKind,
  HubClientStatus,
  HubGuardianCreatePayload,
  HubGuardianUpdatePayload,
} from './api/hubGuardiansApi';
export { hubPetsApi } from './api/hubPetsApi';
export type { HubPet, HubPetGuardianRef } from './api/hubPetsApi';
export { hubClinicSettingsApi } from './api/hubClinicSettingsApi';
export type {
  HubClinicSettings,
  HubCupomWidthMm,
  HubMultipetPickupBilling,
  PatchHubClinicSettingsPayload,
} from './api/hubClinicSettingsApi';
export { hubPartnerClinicsApi } from './api/hubPartnerClinicsApi';
export type {
  HubPartnerClinic,
  CareLocationKind,
  CareLocationPayload,
} from './api/hubPartnerClinicsApi';
export { hubServiceGroupsApi } from './api/hubServiceGroupsApi';
export type { HubServiceGroupRow } from './api/hubServiceGroupsApi';
export { hubStaffApi } from './api/hubStaffApi';
export { hubInvitationsApi } from './api/hubInvitationsApi';
export type { HubStaffMember, HubProfessionalKind, HubStaffAccessRole } from './api/hubStaffApi';
export { HubVetStampImageField } from './components/clinical/HubVetStampImageField';
export { HubSignaturePadModal } from './components/clinical/HubSignaturePadModal';
export { HubCreateVetStampModal } from './components/clinical/HubCreateVetStampModal';
export {
  HubMissingStampConfirmModal,
  resolveMissingStampFlags,
} from './components/clinical/HubMissingStampConfirmModal';
export { hubServiceTypesApi } from './api/hubServiceTypesApi';
export type { HubServiceType, HubServiceGroup } from './api/hubServiceTypesApi';
export { default as HubGuardiansPage } from './pages/HubGuardiansPage';
export { default as HubGuardianDetailPage } from './pages/HubGuardianDetailPage';
export { default as HubPetsPage } from './pages/HubPetsPage';
export { default as HubPetDetailPage } from './pages/HubPetDetailPage';
export { default as HubPetWizardPage } from './pages/HubPetWizardPage';
export { default as HubServicosRoutes } from './pages/servicos/HubServicosRoutes';
export { default as HubSystemSettingsRoutes } from './pages/configuracoes/HubSystemSettingsRoutes';
export { default as HubServiceTypesPage } from './pages/HubServiceTypesPage';
export { default as HubEstoqueRoutes } from './pages/estoque/HubEstoqueRoutes';
export { default as HubStaffPage } from './pages/equipe/HubStaffPage';
export { default as HubSupportTicketsPage } from './pages/suporte/HubSupportTicketsPage';
export { HubSupportTicketModal } from './pages/suporte/HubSupportTicketModal';
export {
  hubSupportTicketsApi,
  HUB_SUPPORT_TICKETS_UPDATED_EVENT,
  notifyHubSupportTicketsUpdated,
} from './api/hubSupportTicketsApi';
export type {
  HubSupportTicket,
  HubSupportTicketCategory,
  HubSupportTicketPriority,
  HubSupportTicketStatus,
  HubTicketMessage,
  HubTicketEvaluation,
} from './api/hubSupportTicketsApi';
export { default as HubAgendaPage } from './pages/agenda/HubAgendaPage';
export { default as HubClinicRoutes } from './pages/clinica/HubClinicRoutes';
export { default as HubStandalonePrescriptionPage } from './pages/clinica/HubStandalonePrescriptionPage';
export {
  HubStandaloneExamOrderPage,
  HubStandaloneReferralPage,
} from './pages/clinica/HubStandaloneSolicitacaoPage';
export { default as HubGroomingRoutes } from './pages/grooming/HubGroomingRoutes';
export { default as HubReceptionPage } from './pages/reception/HubReceptionPage';
export { default as HubGroomingQueuePage } from './pages/grooming/HubGroomingQueuePage';
export { default as HubGroomingFloorPage } from './pages/grooming/HubGroomingFloorPage';
export { hubGroomingApi } from './api/hubGroomingApi';
export type { GroomingDayBoardItem, GroomingDayBoardResponse } from './api/hubGroomingApi';
export { default as HubPickupRoutes } from './pages/pickup/HubPickupRoutes';
export { default as HubPickupPage } from './pages/pickup/HubPickupPage';
export { default as PickupMyRoutePage } from './pages/pickup/PickupMyRoutePage';
export { default as PickupRouteMonitorPage } from './pages/pickup/PickupRouteMonitorPage';
export { default as HubImpressoesRoutes } from './pages/impressoes/HubImpressoesRoutes';
export { hubPickupApi } from './api/hubPickupApi';
export type {
  PickupDayBoardItem,
  PickupDayBoardResponse,
  PickupDirection,
  PickupRoute,
  PickupRouteStatus,
  PickupStop,
  PickupStopEvent,
  PickupStopStatus,
  PickupRoutesResponse,
  PickupRouteDetailResponse,
  PickupGuardian,
} from './api/hubPickupApi';
export { default as PickupStopDrawer } from './pages/pickup/PickupStopDrawer';
export type { PickupStopDrawerProps } from './pages/pickup/PickupStopDrawer';
export { default as PickupDriverView } from './pages/pickup/PickupDriverView';
export { default as HubBoardingRoutes } from './pages/boarding/HubBoardingRoutes';
export { default as HubBoardingPage } from './pages/boarding/HubBoardingPage';
export { default as HubBoardingFloorPage } from './pages/boarding/HubBoardingFloorPage';
export { hubBoardingApi } from './api/hubBoardingApi';
export type {
  BoardingDayBoardItem,
  BoardingDayBoardResponse,
  BoardingReservation,
  BoardingUnitSettings,
  BoardingOccupancyResponse,
  BoardingCalendarEvent,
  BoardingCalendarResponse,
} from './api/hubBoardingApi';
export { hubEncountersApi, hubClinicalApi, hubClinicalExamsApi, hubSpecialistReferralsApi, openHubPrescriptionPdf, openHubClinicalDocumentPdf, openBlankPdfPreviewTab, downloadHubPrescriptionPdf } from './api/hubClinicalApi';
export type { PrescriptionPdfOpenResult, HubClinicalDocumentRow, HubSpecialistReferral } from './api/hubClinicalApi';
export type { HubEncounter, HubEncounterStatus, DayBoardItem, HubPrescriptionDocumentRow, HubPrescriptionDocumentStatus } from './api/hubClinicalApi';
export {
  fetchPublicPrescriptionByToken,
  fetchPublicPrescriptionByCode,
  normalizeValidationCodeInput,
  publicPrescriptionPdfUrl,
  VALIDATION_CODE_REGEX,
} from './api/hubPrescriptionPublicApi';
export {
  fetchPublicExamOrderByToken,
  fetchPublicExamOrderByCode,
  normalizeExamOrderCodeInput,
  publicExamOrderPdfUrl,
  EXAM_ORDER_CODE_REGEX,
} from './api/hubExamOrderPublicApi';
export type { HubPublicExamOrderPayload, HubPublicExamOrderItem } from './api/hubExamOrderPublicApi';
export {
  fetchPublicSpecialistReferralByToken,
  fetchPublicSpecialistReferralByCode,
  normalizeSpecialistReferralCodeInput,
  publicSpecialistReferralPdfUrl,
  SPECIALIST_REFERRAL_CODE_REGEX,
} from './api/hubSpecialistReferralPublicApi';
export type { HubPublicSpecialistReferralPayload, HubPublicSpecialistReferralItem } from './api/hubSpecialistReferralPublicApi';
export type {
  HubPublicPrescriptionPayload,
  HubPublicPrescriptionMedication,
  HubPublicPrescriptionStatus,
  HubPublicPrescriptionResponse,
} from './api/hubPrescriptionPublicApi';
export { default as HubPrescriptionPublicView } from './pages/clinica/HubPrescriptionPublicView';
export type { HubPrescriptionPublicViewProps } from './pages/clinica/HubPrescriptionPublicView';
export { HubPrescriptionHistoryList } from './components/clinical/HubPrescriptionHistoryList';
export type { HubPrescriptionHistoryListProps } from './components/clinical/HubPrescriptionHistoryList';
export { HubEncounterClinicalDocumentsList } from './components/clinical/HubEncounterClinicalDocumentsList';
export { default as HubExamOrderPublicView } from './pages/clinica/HubExamOrderPublicView';
export type { HubExamOrderPublicViewProps } from './pages/clinica/HubExamOrderPublicView';
export { default as HubSpecialistReferralPublicView } from './pages/clinica/HubSpecialistReferralPublicView';
export type { HubSpecialistReferralPublicViewProps } from './pages/clinica/HubSpecialistReferralPublicView';
export { default as HubOrcamentosRoutes } from './pages/orcamentos/HubOrcamentosRoutes';
export { default as HubQuotePublicView } from './pages/orcamentos/HubQuotePublicView';
export { default as BoardingCarePublicView } from './pages/boarding/BoardingCarePublicView';
export type { BoardingCarePublicData, BoardingCarePublicSubmit } from './pages/boarding/BoardingCarePublicView';
export { default as HubClinicPublicLanding } from './pages/public-profile/HubClinicPublicLanding';
export type { HubClinicPublicLandingProps } from './pages/public-profile/HubClinicPublicLanding';
export type {
  HubClinicPublicLandingData,
  HubPublicThemePreset,
  HubPublicSocialLinks,
  HubPublicBusinessHours,
} from './pages/public-profile/clinicPublicProfileTypes';
export { hubProspectsApi } from './api/hubProspectsApi';
export type { HubProspect } from './api/hubProspectsApi';
export { hubQuotesApi, openHubQuotePdf, downloadHubQuotePdf } from './api/hubQuotesApi';
export type {
  HubQuote,
  HubQuoteStatus,
  HubQuoteBillingState,
  HubQuotePetInput,
  HubQuoteLine,
} from './api/hubQuotesApi';
export type { HubComandaOriginType, HubComandaItem, HubComandaDetailResponse, HubComandaOpenBody, HubComandaManualLine, HubPublicComandaResponse, HubPublicComandaPet, HubComandaAllowedGuardian, HubComandaGuardianEmbed, HubComandaEditContext, HubComandaEditScopes } from './api/hubComandaApi';
export {
  hubComandaApi,
  openHubComandaPdf,
  downloadHubComandaPdf,
  openHubComandaCupomPdf,
} from './api/hubComandaApi';
export { ComandaCheckoutDrawer } from './pages/finance/ComandaCheckoutDrawer';
export type { ComandaCheckoutDrawerProps } from './pages/finance/ComandaCheckoutDrawer';
export {
  hubFinancialApi,
  HUB_CASH_SESSION_UPDATED_EVENT,
  notifyHubCashSessionUpdated,
} from './api/hubFinancialApi';
export type {
  HubFinanceUnbilledItem,
  HubFinanceUnbilledSourceType,
  HubFinanceReceivable,
  HubFinanceDashboardSummary,
  HubFinanceCashFlowDay,
  HubFinanceExpense,
  HubFinanceExpenseCategory,
  HubPaymentMethod,
  HubCashSession,
  HubCommissionBasis,
  HubCommissionRule,
  HubCommissionPreviewLine,
  HubCommissionPreviewResponse,
  HubFinanceRevenueReport,
  HubFinanceRevenueSeriesReport,
  HubFinanceTicketAverageReport,
  HubFinanceTopServicesReport,
  HubFinanceAgingReport,
  HubChargeBundle,
  HubChargeBundleItem,
  HubChargeBundleStatus,
  HubPublicChargeBundleResponse,
} from './api/hubFinancialApi';
export {
  enviarPendentesAoFinanceiro,
  enviarComandasAbertasAoFinanceiro,
  isSkippableFinanceHandoffError,
} from './pages/finance/caixaHandoffUtils';
export type { HandoffResult } from './pages/finance/caixaHandoffUtils';
export {
  shouldPromptCaixaExitOnLeave,
  caixaExitPromptCopy,
  CAIXA_EXIT_CLOSING_LEAD_MINUTES,
  CAIXA_EXIT_FALLBACK_CLOSE_HM,
} from './pages/finance/caixaExitGuardPolicy';
export type {
  CaixaExitPromptDecision,
  CaixaExitPromptReason,
} from './pages/finance/caixaExitGuardPolicy';
export { ymdSaoPaulo, isPreviousDaySaoPaulo } from './utils/ymdSaoPaulo';
export { default as HubCaixaPage } from './pages/finance/HubCaixaPage';
export { default as HubComandaPage } from './pages/finance/HubComandaPage';
export { default as HubComandaFinancePage } from './pages/finance/HubComandaFinancePage';
export { default as HubComandaReadyToSendPage } from './pages/finance/HubComandaReadyToSendPage';
export { default as HubChargeBundleReadyToSendPage } from './pages/finance/HubChargeBundleReadyToSendPage';
export { HubComandaPublicView } from './pages/finance/HubComandaPublicView';
export { HubChargeBundlePublicView } from './pages/finance/HubChargeBundlePublicView';
export type { HubChargeBundlePublicPayload, HubChargeBundlePublicViewProps } from './pages/finance/HubChargeBundlePublicView';
export { ChargeBundleHistorySection } from './pages/finance/ChargeBundleHistorySection';
export { default as HubFinanceiroPage } from './pages/finance/HubFinanceiroPage';
export { default as HubFiscalRoutes } from './pages/fiscal/HubFiscalRoutes';
export { hubFiscalApi } from './api/hubFiscalApi';
export { hubRecebeApi } from './api/hubRecebeApi';
export type { HubRecebeIntent, HubRecebeException } from './api/hubRecebeApi';
export { default as HubRecebeSettingsCard } from './pages/configuracoes/HubRecebeSettingsCard';
export { default as HubRecebeSettingsPage } from './pages/configuracoes/HubRecebeSettingsPage';
export { default as HubRecebeTapBridgePage } from './pages/finance/HubRecebeTapBridgePage';
export { default as HubRecebeTapReturnPage } from './pages/finance/HubRecebeTapReturnPage';
export { default as RecebePaymentLinkPanel } from './pages/finance/RecebePaymentLinkPanel';
export { default as RecebeExceptionsSection } from './pages/finance/RecebeExceptionsSection';
export type {
  HubFiscalStatusResponse,
  HubFiscalCapabilitiesResponse,
  HubFiscalEligibilityPreviewResponse,
} from './api/hubFiscalApi';
export { default as HubDashboardPage } from './pages/finance/HubDashboardPage';
export { default as HubTodayDashboardPage } from './pages/dashboard/HubTodayDashboardPage';
export type { HubDayOpsSummary } from './pages/dashboard/todayOpsTypes';
export { default as HubRelatoriosPage } from './pages/finance/HubRelatoriosPage';
export { unitShortLabel, unitOperationalLabel } from './utils/unitDisplayLabel';
export type { UnitDisplaySource } from './utils/unitDisplayLabel';
export { maskTaxIdForList } from './utils/maskTaxId';
export { buildWhatsappLink, normalizeBrPhone } from './utils/whatsappLink';
export { formatBrPhoneInput, formatBrPhoneFromApi, formatBrPhoneDisplay, digitsOnlyBrPhone } from './utils/formatBrPhone';
export {
  allowsPublicServicePrice,
  PUBLIC_PRICE_ALLOWED_SERVICE_GROUPS,
  PUBLIC_PRICE_EVALUATION_NOTE,
} from './utils/serviceTypeSlug';
export {
  formatBrTaxIdInput,
  formatBrTaxIdFromApi,
  formatBrTaxIdDisplay,
  formatBrCpfInput,
  formatBrCnpjInput,
  digitsOnlyBrTaxId,
} from './utils/formatBrTaxId';
export type { BrTaxIdMode } from './utils/formatBrTaxId';
export { renderTemplate, DEFAULT_TEMPLATES, TEMPLATE_LABELS, TEMPLATE_PLACEHOLDER_HINTS, TEMPLATE_VARS } from './utils/hubMessageTemplates';
export type { MessageTemplateKey } from './utils/hubMessageTemplates';
export { useMessageTemplates } from './utils/useMessageTemplates';
export { logMessageAttempt } from './api/hubMessageLogsApi';
export type { MessageLogChannel, CreateMessageLogPayload } from './api/hubMessageLogsApi';
