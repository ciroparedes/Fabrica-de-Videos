// ============================================================================
// FÁBRICA DE VIDEOS — FLUJO PROGRESIVO (ETAPA 0 OPCIONAL + 6 PASOS)
// 0: Investigación · 1: Voz · 2: Historia · 3: Flow · 4: Montaje · 5: Dirección · 6: Render
// ============================================================================

const STAGE_ORDER = ['investigacion', 'textos', 'historia', 'flow', 'produccion', 'documentos', 'postproduccion'];
const STAGE_TO_KEY = {
  investigacion: 'research',
  textos: 'voice',
  historia: 'direction',
  flow: 'flow',
  produccion: 'montage',
  documentos: 'production',
  postproduccion: 'render',
};
const KEY_TO_STAGE = {
  research: 'investigacion',
  voice: 'textos',
  direction: 'historia',
  flow: 'flow',
  montage: 'produccion',
  production: 'documentos',
  review: 'postproduccion',
  render: 'postproduccion',
};
const STAGE_SHORT_NAMES = {
  research: '0. Investigación',
  voice: '1. Voz 1.0x',
  direction: '2. Dirección',
  flow: '3. Google Flow',
  montage: '4. Montaje Base',
  production: '5. Producción',
  review: 'Revisión',
  render: '6. Render TikTok',
};
const STAGE_KICKERS = {
  investigacion: 'ETAPA 0 · PREPRODUCCIÓN',
  textos: 'PASO 1 DE 6',
  historia: 'PASO 2 DE 6',
  flow: 'PASO 3 DE 6',
  produccion: 'PASO 4 DE 6',
  documentos: 'PASO 5 DE 6',
  postproduccion: 'PASO 6 DE 6',
};
const STAGE_FULL_TITLES = {
  investigacion: '0. Investigación y Guion (1–10 min)',
  textos: '1. Voz 1.0x',
  historia: '2. Dirección',
  flow: '3. Google Flow',
  produccion: '4. Montaje Base',
  documentos: '5. Producción',
  postproduccion: '6. Capturas QA y Render',
};

const state = {
  projects: [],
  activeProjectId: null,
  activeSection: 'textos',
  searchQuery: '',
  sortBy: 'recent',
  homeStatusFilter: 'all',
  localVoices: [],
  remoteVoices: [],
  voiceCheck: null,
  hasSavedConsent: false,
  sceneViewMode: {},
  saveDebounceTimer: null,
  dirtyScriptProjectId: null,
  pendingDeleteAction: null,
  sourceWavBase64: null,
  consentWavBase64: null,
  documentsRefreshing: false,
  fabricaStatus: {},
  fabricaRefreshingProject: null,
  workspacePollTimer: null,
  liveClockTimer: null,
  userToggledStages: {},
  lastAutoStageByProject: {},
  monitorSelectionByProject: {},
  selectedSceneByProject: {},
  manualMasterEditorOpen: {},
  continuousVoiceMode: true,
  activeDetailTab: 'guion',
  tiktokMdCache: {},
  livePlayheadSecByProject: {},
  workspaceViewMode: 'bento',
  researchDetailByProject: {},
  editorialCatalog: null,
  editorialRadar: null,
  visualSystemCatalog: null,
  selectedVisualStyleId: null,
  visualStyleGuideOpen: false,
  activeHomeView: 'productions',
  activeSettingsSection: 'appearance',
  settingsOverview: null,
  selectedFlowId: null,
  flowPauseTimer: null,
  returnWorkspaceProjectId: null,
  returnWorkspaceSection: null,
  activeEditorialTab: 'registry',
  activeVisualTab: 'anchors',
  visualPrimitiveFamily: 'all',
  visualPrimitiveSearch: '',
  highlightedPrimitiveName: null,
  activeVisualAnchorId: null,
  radarCategoryFilter: 'all',
  radarSourceFilter: 'all',
  radarSearchQuery: '',
};

// --- Vistas principales ---
const projectsHomeView = document.getElementById('projects-home-view');
const projectWorkspaceView = document.getElementById('project-workspace-view');
const homeMain = document.getElementById('home-main');
const homeRadarView = document.getElementById('home-radar-view');
const homeEditorialView = document.getElementById('home-editorial-view');
const homeVisualView = document.getElementById('home-visual-view');
const homeSettingsView = document.getElementById('home-settings-view');
const homePrimaryNav = document.getElementById('home-primary-nav');
const homeBrandBtn = document.getElementById('home-brand-btn');
const homeNavProductions = document.getElementById('home-nav-productions');
const homeNavRadar = document.getElementById('home-nav-radar');
const homeNavVisual = document.getElementById('home-nav-visual');
const visualSystemNavCount = document.getElementById('visual-system-nav-count');
const visualSystemSummaryBadge = document.getElementById('visual-system-summary-badge');
const visualSystemRefreshBtn = document.getElementById('visual-system-refresh-btn');
const visualAnchorDialog = document.getElementById('visual-anchor-dialog');
const homeReturnWorkspaceBtn = document.getElementById('home-return-workspace-btn');
const workspaceMain = document.getElementById('workspace-main');
const studioBentoGrid = document.getElementById('studio-bento-grid');
const factoryCanvasWorkspace = document.getElementById('factory-canvas-workspace');
const wsViewBentoBtn = document.getElementById('ws-view-bento-btn');
const wsViewFactoryBtn = document.getElementById('ws-view-factory-btn');

// --- Controles de Pantalla Principal de Proyectos ---
const projectsCountBadge = document.getElementById('projects-count-badge');
const projectsSearchInput = document.getElementById('projects-search-input');
const projectsSortSelect = document.getElementById('projects-sort-select');
const projectsEmptyState = document.getElementById('projects-empty-state');
const projectsEmptyTitle = document.getElementById('projects-empty-title');
const projectsEmptyDesc = document.getElementById('projects-empty-desc');
const projectsGrid = document.getElementById('projects-grid');
const btnNewProjectTop = document.getElementById('btn-new-project-top');
const btnNewProjectEmpty = document.getElementById('btn-new-project-empty');
const homeOpenSettingsBtn = document.getElementById('home-open-settings-btn');
const homeStatusTablist = document.getElementById('home-status-tablist');
const homeCountAll = document.getElementById('home-count-all');
const homeCountActive = document.getElementById('home-count-active');
const homeCountDone = document.getElementById('home-count-done');
const homeCountDraft = document.getElementById('home-count-draft');
const homeSummaryInline = document.getElementById('home-summary-inline');
const homeDeckColumns = document.getElementById('home-deck-columns');
const homePillarsEqualizer = document.getElementById('home-pillars-equalizer');
const homeNextPillarNote = document.getElementById('home-next-pillar-note');
const homeRadarOpportunities = document.getElementById('home-radar-opportunities');
const homeRadarStatusNote = document.getElementById('home-radar-status-note');
const homeRadarOpenAllBtn = document.getElementById('home-radar-open-all-btn');
const homePulseOpenRegistryBtn = document.getElementById('home-pulse-open-registry-btn');

// --- Barra Superior y Sub-pestañas Centrales ---
const btnBackToProjects = document.getElementById('btn-back-to-projects');
const wsProjectName = document.getElementById('ws-project-name');
const wsRenameProjectBtn = document.getElementById('ws-rename-project-btn');
const wsQuickProjectSwitcher = document.getElementById('ws-quick-project-switcher');
const wsVoiceSummaryLabel = document.getElementById('ws-voice-summary-label');
const wsStageProgressPill = document.getElementById('ws-stage-progress-pill');
const wsOverallProgressBar = document.getElementById('ws-overall-progress-bar');
const topbarRenderCtaBtn = document.getElementById('topbar-render-cta-btn');
const wsSaveStatus = document.getElementById('ws-save-status');
const wsSaveProjectBtn = document.getElementById('ws-save-project-btn');
const wsOpenSettingsBtn = document.getElementById('ws-open-settings-btn');
const wsTotalTimePill = document.getElementById('ws-total-time-pill');
const globalActivityPill = document.getElementById('global-activity-pill');
const globalActivityLabel = document.getElementById('global-activity-label');
const globalActivityPct = document.getElementById('global-activity-pct');

const studioStageTablist = document.getElementById('studio-stage-tablist');
const centerScenesTabLabel = document.getElementById('center-scenes-tab-label');
const toggleMasterScriptBtn = document.getElementById('toggle-master-script-btn');
const masterScriptEditorPanel = document.getElementById('master-script-editor-panel');
const telemetryGoalBar = document.getElementById('telemetry-goal-bar');

const workbenchStageKicker = document.getElementById('workbench-stage-kicker');
const workbenchStageTitle = document.getElementById('workbench-stage-title');
const workbenchStageStateBadge = document.getElementById('workbench-stage-state-badge');
const workbenchPrevStageBtn = document.getElementById('workbench-prev-stage-btn');
const workbenchNextStageBtn = document.getElementById('workbench-next-stage-btn');
const timelineSummaryBadge = document.getElementById('timeline-summary-badge');
const studioTimelineTrack = document.getElementById('studio-timeline-track');

// --- Módulo Bento C: Inspector Contextual de Escena / Momento ---
const sceneDetailHeading = document.getElementById('scene-detail-heading');
const sceneDetailContextPill = document.getElementById('scene-detail-context-pill');
const sceneDetailCopyBox = document.getElementById('scene-detail-copy-box');
const sceneDetailMeta = document.getElementById('scene-detail-meta');
const sceneDetailTailBadge = document.getElementById('scene-detail-tail-badge');
const sceneDetailToneBadge = document.getElementById('scene-detail-tone-badge');
const sceneDetailEditBtn = document.getElementById('scene-detail-edit-btn');
const sceneDetailEmotionSelect = document.getElementById('scene-detail-emotion-select');
const sceneDetailPlayWavBtn = document.getElementById('scene-detail-play-wav-btn');
const sceneDetailApplyEmotionBtn = document.getElementById('scene-detail-apply-emotion-btn');
const sceneDetailVisualInfo = document.getElementById('scene-detail-visual-info');
const detailPrevSceneBtn = document.getElementById('detail-prev-scene-btn');
const detailNextSceneBtn = document.getElementById('detail-next-scene-btn');
const detailSceneCounter = document.getElementById('detail-scene-counter');

// --- Paneles de las Etapas (Historia Primero · Foco Único sin Acordeón) ---
const wsPanelInvestigacion = document.getElementById('ws-panel-investigacion');
const wsPanelTextos = document.getElementById('ws-panel-textos');
const wsPanelHistoria = document.getElementById('ws-panel-historia');
const wsPanelFlow = document.getElementById('ws-panel-flow');
const wsPanelProduccion = document.getElementById('ws-panel-produccion');
const wsPanelDocumentos = document.getElementById('ws-panel-documentos');
const wsPanelPostproduccion = document.getElementById('ws-panel-postproduccion');
const STAGE_PANELS_BY_NAME = {
  investigacion: wsPanelInvestigacion,
  textos: wsPanelTextos,
  historia: wsPanelHistoria,
  flow: wsPanelFlow,
  produccion: wsPanelProduccion,
  documentos: wsPanelDocumentos,
  postproduccion: wsPanelPostproduccion,
};

// --- Etapa 0: Investigación, Memoria Anti-Repetición y Guion ---
const researchChatRequest = document.getElementById('research-chat-request');
const researchStageStatus = document.getElementById('research-stage-status');
const researchMetaStrip = document.getElementById('research-meta-strip');
const researchEmptyBox = document.getElementById('research-empty-box');
const researchEmptyLabel = document.getElementById('research-empty-label');
const researchContentGrid = document.getElementById('research-content-grid');
const researchThesisText = document.getElementById('research-thesis-text');
const researchAngleText = document.getElementById('research-angle-text');
const researchConceptsBlock = document.getElementById('research-concepts-block');
const researchTermsGroup = document.getElementById('research-terms-group');
const researchTermsList = document.getElementById('research-terms-list');
const researchExamplesGroup = document.getElementById('research-examples-group');
const researchExamplesList = document.getElementById('research-examples-list');
const researchRenderedMd = document.getElementById('research-rendered-md');
const researchSourcesCountPill = document.getElementById('research-sources-count-pill');
const researchSourcesList = document.getElementById('research-sources-list');
const researchRawMd = document.getElementById('research-raw-md');
const researchDlMd = document.getElementById('research-dl-md');
const researchDlScript = document.getElementById('research-dl-script');
const researchDraftTextarea = document.getElementById('research-draft-textarea');
const researchDraftStats = document.getElementById('research-draft-stats');
const researchSaveDraftBtn = document.getElementById('research-save-draft-btn');
const researchPromoteBtn = document.getElementById('research-promote-btn');
const researchGotoVoiceBtn = document.getElementById('research-goto-voice-btn');
const researchRepromoteLink = document.getElementById('research-repromote-link');
const researchDraftCadenceNote = document.getElementById('research-draft-cadence-note');
const researchFeedback = document.getElementById('research-feedback');
const refreshResearchBtn = document.getElementById('refresh-research-btn');
const openEditorialFromStage0Btn = document.getElementById('open-editorial-from-stage0-btn');
const researchViewTablist = document.getElementById('research-view-tablist');
const researchTabBtnScript = document.getElementById('research-tab-btn-script');
const researchTabBtnDossier = document.getElementById('research-tab-btn-dossier');
const researchTabpanelScript = document.getElementById('research-tabpanel-script');
const researchTabpanelDossier = document.getElementById('research-tabpanel-dossier');
const homeOpenEditorialBtn = document.getElementById('home-open-editorial-btn');
const editorialDialogTablist = document.getElementById('editorial-dialog-tablist');
const editorialTabRadarCount = document.getElementById('editorial-tab-radar-count');
const editorialTabRegistryCount = document.getElementById('editorial-tab-registry-count');
const editorialPillarsStrip = document.getElementById('editorial-pillars-strip');
const editorialPillarFilter = document.getElementById('editorial-pillar-filter');
const editorialSyncBtn = document.getElementById('editorial-sync-btn');
const editorialTopicsCount = document.getElementById('editorial-topics-count');
const editorialTopicsList = document.getElementById('editorial-topics-list');
const editorialStyleTextarea = document.getElementById('editorial-style-textarea');
const editorialSaveStyleBtn = document.getElementById('editorial-save-style-btn');
const editorialDialogFeedback = document.getElementById('editorial-dialog-feedback');
const editorialRadarBadge = document.getElementById('editorial-radar-badge');
const editorialRadarMeta = document.getElementById('editorial-radar-meta');
const editorialRadarList = document.getElementById('editorial-radar-list');
const editorialRadarCategories = document.getElementById('editorial-radar-categories');
const editorialRadarExclusionsList = document.getElementById('editorial-radar-exclusions-list');
const editorialRadarExclusionForm = document.getElementById('editorial-radar-exclusion-form');
const editorialRadarExclusionInput = document.getElementById('editorial-radar-exclusion-input');
const editorialRadarSearchInput = document.getElementById('editorial-radar-search-input');
const editorialRadarSourceFilter = document.getElementById('editorial-radar-source-filter');
const editorialRadarLangFilter = document.getElementById('editorial-radar-lang-filter');
const editorialRadarRefreshBtn = document.getElementById('editorial-radar-refresh-btn');
const editorialYtKeyStatus = document.getElementById('editorial-yt-key-status');
const editorialYtKeyInput = document.getElementById('editorial-yt-key-input');
const editorialYtKeySaveBtn = document.getElementById('editorial-yt-key-save-btn');

// --- Etapa 1: Guion y Voz 1.0x ---
const bpMediaFileInput = document.getElementById('bp-media-file');
const bpMediaMeta = document.getElementById('bp-media-meta');
const bpRefPlayerBox = document.getElementById('bp-ref-player-box');
const bpRefPlayer = document.getElementById('bp-ref-player');
const bpTextInput = document.getElementById('bp-text-input');
const bpWordCounter = document.getElementById('bp-word-counter');
const bpSceneEstimator = document.getElementById('bp-scene-estimator');
const bpClearBtn = document.getElementById('bp-clear-btn');
const smartBlueprintBtn = document.getElementById('smart-blueprint-btn');
const ttsFeedback = document.getElementById('tts-feedback');
const textosOpenProduccionBtn = document.getElementById('textos-open-produccion-btn');
const voiceSelectorCards = document.getElementById('voice-selector-cards');
const activeVoiceSelect = document.getElementById('active-voice-select');
const preparationResults = document.getElementById('preparation-results');
const preparationStatus = document.getElementById('preparation-status');
const preparationNote = document.getElementById('preparation-note');
const preparationScenes = document.getElementById('preparation-scenes');
const retryPendingScenesBtn = document.getElementById('retry-pending-scenes-btn');
const flowDelivery = document.getElementById('flow-delivery');
const kpiAcoustics = document.getElementById('kpi-acoustics');
const bpDlJson = document.getElementById('bp-dl-json');
const copyJsonBtn = document.getElementById('copy-json-btn');
const drawerCopyJsonBtn = document.getElementById('drawer-copy-json-btn');
const toggleJsonDrawerBtn = document.getElementById('toggle-json-drawer-btn');
const closeJsonDrawerBtn = document.getElementById('close-json-drawer-btn');
const jsonInspectorDrawer = document.getElementById('json-inspector-drawer');
const bpJsonViewer = document.getElementById('bp-json-viewer');

// --- Etapa 3: Montaje y Sincronización ---
const produccionEmptyState = document.getElementById('produccion-empty-state');
const produccionGotoTextosBtn = document.getElementById('produccion-goto-textos-btn');
const produccionMainContent = document.getElementById('produccion-main-content');
const kpiDuration = document.getElementById('kpi-duration');
const kpiScenes = document.getElementById('kpi-scenes');
const kpiWords = document.getElementById('kpi-words');
const retimeReadyCounter = document.getElementById('retime-ready-counter');
const flowBatchVideoInput = document.getElementById('flow-batch-video-input');
const mergeRenderBtn = document.getElementById('merge-render-btn');
const flowRetimeFeedback = document.getElementById('flow-retime-feedback');
const mergeFeedback = document.getElementById('merge-feedback');
const mergeResultBox = document.getElementById('merge-result-box');
const mergedFinalVideo = document.getElementById('merged-final-video');
const mergedFinalMeta = document.getElementById('merged-final-meta');
const mergedStreamCopyBadge = document.getElementById('merged-stream-copy-badge');
const mergedFinalDl = document.getElementById('merged-final-dl');
const previewBaseInMonitorBtn = document.getElementById('preview-base-in-monitor-btn');
const sceneSlotsGrid = document.getElementById('scene-slots-grid');

// --- Etapa 2 (Historia Visual) y Etapa 4 (Dirección) ---
const storyStageStatus = document.getElementById('story-stage-status');
const storyChatRequest = document.getElementById('story-chat-request');
const refreshDocumentsBtn = document.getElementById('refresh-documents-btn');
const documentsStatus = document.getElementById('documents-status');
const documentsFeedback = document.getElementById('documents-feedback');
const documentsList = document.getElementById('documents-list');
const documentsChatRequest = document.getElementById('documents-chat-request');
const storyBeatsPreview = document.getElementById('story-beats-preview');

// --- Etapa 6: Postproducción y Entrega TikTok ---
const previewFinalInMonitorBtn = document.getElementById('preview-final-in-monitor-btn');
const previewCoverInMonitorBtn = document.getElementById('preview-cover-in-monitor-btn');
const postproductionCoverDownload = document.getElementById('postproduction-cover-download');
const postproductionMdDownload = document.getElementById('postproduction-md-download');
const tiktokMdPreviewDetails = document.getElementById('tiktok-md-preview-details');
const tiktokMdPreviewCode = document.getElementById('tiktok-md-preview-code');

// --- Progreso HTTP en Vivo ---
const bpProgressBox = document.getElementById('bp-progress-box');
const bpProgressTitle = document.getElementById('bp-progress-title');
const bpProgressElapsed = document.getElementById('bp-progress-elapsed');
const bpProgressPct = document.getElementById('bp-progress-pct');
const bpProgressBar = document.getElementById('bp-progress-bar');
const bpProgressSteps = document.getElementById('bp-progress-steps');
const bpProgressDetail = document.getElementById('bp-progress-detail');
const retimeProgressBatch = document.getElementById('retime-progress-batch');

// --- Columna Derecha: Monitor 9:16 Unificado + Telemetría ---
const studioMonitorCard = document.getElementById('studio-monitor-card');
const studioMonitorViewport = document.getElementById('studio-monitor-viewport');
const monitorSourceBadge = document.getElementById('monitor-source-badge');
const monitorSourceSwitcher = document.getElementById('monitor-source-switcher');
const monitorSceneStrip = document.getElementById('monitor-scene-strip');
const monitorScenePills = document.getElementById('monitor-scene-pills');
const monitorSceneSubmode = document.getElementById('monitor-scene-submode');
const monitorGuideBtn = document.getElementById('monitor-guide-btn');
const monitorGuideLabel = document.getElementById('monitor-guide-label');
const monitorSafeGuides = document.getElementById('monitor-safe-guides');
const monitorExpandBtn = document.getElementById('monitor-expand-btn');
const monitorFullscreenBtn = document.getElementById('monitor-fullscreen-btn');
const monitorExpandedBar = document.getElementById('monitor-expanded-bar');
const monitorStepBackBtn = document.getElementById('monitor-step-back-btn');
const monitorStepFwdBtn = document.getElementById('monitor-step-fwd-btn');
const monitorExpandedPlayBtn = document.getElementById('monitor-expanded-play-btn');
const monitorExpandedPlayIcon = document.getElementById('monitor-expanded-play-icon');
const monitorExpandedTime = document.getElementById('monitor-expanded-time');
const monitorExpandedScrub = document.getElementById('monitor-expanded-scrub');
const monitorExpandedMuteBtn = document.getElementById('monitor-expanded-mute-btn');
const monitorExpandedContext = document.getElementById('monitor-expanded-context');
const monitorExitExpandedBtn = document.getElementById('monitor-exit-expanded-btn');
const studioMonitorVideo = document.getElementById('studio-monitor-video');
const studioMonitorImage = document.getElementById('studio-monitor-image');
const studioMonitorAudioStage = document.getElementById('studio-monitor-audio-stage');
const monitorAudioKicker = document.getElementById('monitor-audio-kicker');
const monitorAudioCopy = document.getElementById('monitor-audio-copy');
const studioMonitorEmpty = document.getElementById('studio-monitor-empty');
const monitorEmptyLabel = document.getElementById('monitor-empty-label');
const ttsOutputPlayer = document.getElementById('tts-output-player');
const playerTrackLabel = document.getElementById('player-track-label');

const telemetryTotalBadge = document.getElementById('telemetry-total-badge');
const telemetryAlertPill = document.getElementById('telemetry-alert-pill');
const telemetryClockSummary = document.getElementById('telemetry-clock-summary');
const workflowMetrics = document.getElementById('workflow-metrics');
const workflowMetricsEngine = document.getElementById('workflow-metrics-engine');
const workflowMetricsCount = document.getElementById('workflow-metrics-count');
const workflowMetricsBody = document.getElementById('workflow-metrics-body');
const telemetryTrajectoryDetails = document.getElementById('telemetry-trajectory-details');
const telemetryTrajectoryBadge = document.getElementById('telemetry-trajectory-badge');
const telemetryTrajectoryBody = document.getElementById('telemetry-trajectory-body');
const telemetryStepsDetails = document.getElementById('telemetry-steps-details');
const telemetryLiveBox = document.getElementById('telemetry-live-box');
const telemetryLiveLabel = document.getElementById('telemetry-live-label');
const telemetryLiveElapsed = document.getElementById('telemetry-live-elapsed');
const telemetryLiveDetail = document.getElementById('telemetry-live-detail');
const telemetryStagesList = document.getElementById('telemetry-stages-list');
const telemetryStepsCount = document.getElementById('telemetry-steps-count');
const telemetryStepsList = document.getElementById('telemetry-steps-list');

// --- Modales (<dialog closedby="any">) ---
const projectModalDialog = document.getElementById('project-modal-dialog');
const projectModalForm = document.getElementById('project-modal-form');
const projectModalTitle = document.getElementById('project-modal-title');
const projectModalId = document.getElementById('project-modal-id');
const projectModalSourceUrl = document.getElementById('project-modal-source-url');
const projectModalSourcePreview = document.getElementById('project-modal-source-preview');
const projectModalName = document.getElementById('project-modal-name');
const projectModalMinutes = document.getElementById('project-modal-minutes');
const projectModalDurationPresets = document.getElementById('project-modal-duration-presets');
const projectModalDurationHint = document.getElementById('project-modal-duration-hint');
const projectModalDesc = document.getElementById('project-modal-desc');
const projectModalDescField = document.getElementById('project-modal-desc-field');
const submitProjectModalBtn = document.getElementById('submit-project-modal-btn');
const closeProjectModalBtn = document.getElementById('close-project-modal-btn');
const cancelProjectModalBtn = document.getElementById('cancel-project-modal-btn');

const confirmDeleteDialog = document.getElementById('confirm-delete-dialog');
const confirmDeleteTitle = document.getElementById('confirm-delete-title');
const confirmDeleteMessage = document.getElementById('confirm-delete-message');
const confirmDeleteScope = document.getElementById('confirm-delete-scope');
const closeConfirmDeleteBtn = document.getElementById('close-confirm-delete-btn');
const cancelConfirmDeleteBtn = document.getElementById('cancel-confirm-delete-btn');
const acceptConfirmDeleteBtn = document.getElementById('accept-confirm-delete-btn');

const radarInspectDialog = document.getElementById('radar-inspect-dialog');
const radarInspectModalTitle = document.getElementById('radar-inspect-modal-title');
const radarInspectModalBody = document.getElementById('radar-inspect-modal-body');
const closeRadarInspectBtn = document.getElementById('close-radar-inspect-btn');
const radarInspectDoneBtn = document.getElementById('radar-inspect-done-btn');
const radarInspectYtLink = document.getElementById('radar-inspect-yt-link');
const radarInspectRefreshBtn = document.getElementById('radar-inspect-refresh-btn');
const radarInspectCopyBtn = document.getElementById('radar-inspect-copy-btn');
const radarInspectCreateBtn = document.getElementById('radar-inspect-create-btn');

const settingsCategoryNav = document.getElementById('settings-category-nav');
const settingsThemeRadios = document.getElementById('settings-theme-radios');
const settingsThemeResolvedNote = document.getElementById('settings-theme-resolved-note');
const settingsDefaultViewRadios = document.getElementById('settings-default-view-radios');
const settingsDefaultStyle = document.getElementById('settings-default-style');
const settingsStyleFeedback = document.getElementById('settings-style-feedback');
const settingsGeminiStatus = document.getElementById('settings-gemini-status');
const settingsGeminiSaveBtn = document.getElementById('settings-gemini-save-btn');
const settingsFlowStatus = document.getElementById('settings-flow-status');
const flowManager = document.getElementById('settings-flow-manager');
const flowAccountList = document.getElementById('settings-flow-accounts');
const flowAddButton = document.getElementById('settings-flow-add-btn');
const flowAddForm = document.getElementById('settings-flow-add-form');
const flowNewEmail = document.getElementById('settings-flow-new-email');
const flowDefaultButton = document.getElementById('settings-flow-default-btn');
const flowRemoveButton = document.getElementById('settings-flow-remove-btn');
const flowBackupToggle = document.getElementById('settings-flow-backup');
const flowFeedback = document.getElementById('settings-flow-feedback');
const settingsFlowAccount = document.getElementById('settings-flow-account');
const settingsFlowEditor = document.getElementById('settings-flow-editor');
const settingsFlowEmail = document.getElementById('settings-flow-email');
const settingsFlowInspectBtn = document.getElementById('settings-flow-inspect-btn');
const settingsFlowLoginBtn = document.getElementById('settings-flow-login-btn');
const settingsFlowMeta = document.getElementById('settings-flow-meta');
const settingsFlowCiro = document.getElementById('settings-flow-ciro');
const settingsFlowBinding = document.getElementById('settings-flow-binding');
const settingsFlowBindingDetail = document.getElementById('settings-flow-binding-detail');
const settingsFlowConfig = document.getElementById('settings-flow-config');
const settingsFlowConfigDetail = document.getElementById('settings-flow-config-detail');
const settingsFlowPause = document.getElementById('settings-flow-pause');
const settingsFlowCooldown = document.getElementById('settings-flow-cooldown');
const settingsPathsList = document.getElementById('settings-paths-list');
const apiKeyInput = document.getElementById('api-key-input');
const toggleKeyBtn = document.getElementById('toggle-key-btn');
const clearCacheBtn = document.getElementById('clear-cache-btn');
const manageVoicesBtn = document.getElementById('manage-voices-btn');
const voiceSettingsFeedback = document.getElementById('settings-voice-feedback');
const syncVoicesBtn = document.getElementById('sync-voices-btn');
const voicesManagerList = document.getElementById('voices-manager-list');
const cloneForm = document.getElementById('clone-form');
const voiceRegisterKeySelect = document.getElementById('voice-register-key');
const voiceDisplayNameInput = document.getElementById('voice-display-name');
const sourceAudioInput = document.getElementById('source-audio-input');
const consentAudioInput = document.getElementById('consent-audio-input');
const sourceBadge = document.getElementById('source-badge');
const consentBadge = document.getElementById('consent-badge');
const sourceFileMeta = document.getElementById('source-file-meta');
const consentFileMeta = document.getElementById('consent-file-meta');
const sourcePreview = document.getElementById('source-preview');
const consentPreview = document.getElementById('consent-preview');
const cloneSubmitBtn = document.getElementById('clone-submit-btn');
const cloneFeedback = document.getElementById('clone-feedback');

// ============================================================================
// LIGHT-DISMISS FALLBACK PARA <dialog closedby="any">
// ============================================================================
function attachLightDismissFallback(dialogEl) {
  if (!dialogEl) return;
  dialogEl.addEventListener?.('close', () => {
    if ('returnValue' in dialogEl) dialogEl.returnValue = '';
  });
  if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (event) => {
      const rect = dialogEl.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    let pressedOutside = false;
    dialogEl.addEventListener('pointerdown', (event) => {
      pressedOutside = isOutside(event);
    });
    dialogEl.addEventListener('pointerup', (event) => {
      if (pressedOutside && isOutside(event)) {
        dialogEl.close();
      }
      pressedOutside = false;
    });
  }
}

[projectModalDialog, confirmDeleteDialog, radarInspectDialog, visualAnchorDialog].forEach(attachLightDismissFallback);

// ============================================================================
// UTILIDADES GENERALES Y FORMATO DE TIEMPOS
// ============================================================================
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(el, message, type = 'info') {
  if (!el) return;
  el.hidden = false;
  el.className = `toast-msg ${type === 'error' ? 'is-error' : type === 'success' ? 'is-success' : ''}`;
  el.textContent = message;
}

function formatRelativeDate(isoStr) {
  if (!isoStr) return 'Reciente';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return 'Reciente';
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 60) return 'Hace unos seg';
  if (diffSec < 3600) return `Hace ${Math.floor(diffSec / 60)} min`;
  if (diffSec < 86400) return `Hace ${Math.floor(diffSec / 3600)} h`;
  return d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short' });
}

function formatDurationCompact(ms) {
  const safeMs = Math.max(0, Number(ms) || 0);
  if (safeMs <= 0) return '0.0s';
  if (safeMs < 60000) {
    return `${(safeMs / 1000).toFixed(safeMs < 10000 ? 1 : 0)}s`;
  }
  const totalSec = Math.round(safeMs / 1000);
  if (totalSec >= 3600) {
    const h = Math.floor(totalSec / 3600);
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return `${h}h ${m}m ${s}s`;
  }
  const m = Math.floor(totalSec / 60);
  const s = String(totalSec % 60).padStart(2, '0');
  return `${m}m ${s}s`;
}

function formatClockMmSs(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  if (totalSec >= 3600) {
    const h = Math.floor(totalSec / 3600);
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return `${h}h ${m}m ${s}s`;
  }
  const m = Math.floor(totalSec / 60);
  const s = String(totalSec % 60).padStart(2, '0');
  return `${m}m ${s}s`;
}

function formatElapsedSec(ms) {
  return formatClockMmSs(ms);
}

function getActiveProject() {
  return state.projects.find((p) => p.id === state.activeProjectId) || null;
}

function isPreparationReady(proj) {
  return Boolean(
    !proj?.localDirty &&
      proj?.blueprint?.escenas?.length &&
      proj.masterWavFileName &&
      (!proj.calibration || proj.calibration.status === 'ready'),
  );
}

function getSelectedCurrentTake(proj, sceneKey) {
  const meta = proj?.sessionMeta;
  const takes = (meta?.takesByScene?.[sceneKey] || []).filter((take) => !take.stale);
  const selected = meta?.selectedTakeByScene?.[sceneKey];
  return (selected ? takes.find((take) => take.takeId === selected) : takes[0]) || null;
}

function getRequiredFlowScenes(proj) {
  return (proj?.blueprint?.escenas || []).filter((sc) => sc && sc.needsFlow !== false);
}

function formatCleanSec(val) {
  const n = Number(val || 0);
  if (!Number.isFinite(n)) return '0';
  return String(Number(n.toFixed(2)));
}

function formatSceneBookendLabel(sc, b, plan, index, totalCount, hasBookendBody) {
  const num = Number(sc?.escena || b?.bloque || plan?.bloque || index + 1);
  const needsFlow = (sc?.needsFlow ?? b?.needsFlow ?? plan?.needsFlow) !== false;
  const beatIds = Array.isArray(sc?.sourceBeatIds) && sc.sourceBeatIds.length ? sc.sourceBeatIds.join('+') : '';
  if (!needsFlow) {
    return beatIds
      ? `Escena ${num} (${beatIds}) · Cuerpo Visual Continuo (sin Flow)`
      : `Escena ${num} · Cuerpo Visual Continuo (sin Flow)`;
  }
  if (beatIds) {
    if (index === 0) return `Escena ${num} (${beatIds}) · Apertura Ciro`;
    if (totalCount > 1 && index === totalCount - 1) return `Escena ${num} (${beatIds}) · Cierre Ciro`;
    return `Escena ${num} (${beatIds}) · Ciro Flow`;
  }
  if (hasBookendBody && index === 0) {
    return `Escena ${num} · Apertura Ciro`;
  }
  if (hasBookendBody && totalCount > 1 && index === totalCount - 1) {
    return `Escena ${num} · Cierre Ciro`;
  }
  return `Escena ${num}`;
}

function countReadyVideos(proj) {
  return getRequiredFlowScenes(proj).filter((sc) => getSelectedCurrentTake(proj, String(sc.escena))).length;
}

function getCurrentFinalVideo(proj) {
  const finalVideo = proj?.sessionMeta?.finalVideo;
  if (!isPreparationReady(proj) || !finalVideo?.url || finalVideo.stale) return null;
  if (Array.isArray(finalVideo.scenesIncluded)) {
    const escenas = proj.blueprint?.escenas || [];
    const requiredFlowCount = getRequiredFlowScenes(proj).length;
    if (
      finalVideo.scenesIncluded.length === 0 ||
      (finalVideo.scenesIncluded.length !== escenas.length &&
        finalVideo.scenesIncluded.length !== requiredFlowCount)
    ) {
      return null;
    }
  }
  return finalVideo;
}

function fabricaFileUrl(projectId, kind, scene, extraQuery = '') {
  const base = `/api/fabrica/projects/${encodeURIComponent(projectId)}/file?kind=${encodeURIComponent(kind)}`;
  const withScene = scene === undefined ? base : `${base}&scene=${encodeURIComponent(scene)}`;
  return extraQuery ? `${withScene}&${extraQuery}` : withScene;
}

// ============================================================================
// CONTROL DE ETAPA ACTIVA EN EL WORKBENCH (FOCO ÚNICO · CERO ACORDEÓN)
// ============================================================================
let lastMonitorSwitcherSignature = '';
let lastTimelineSignature = '';
let lastTelemetryStagesSignature = '';
let lastTelemetryStepsSignature = '';

function computeRecommendedStage(proj) {
  if (!proj) return 'textos';
  const pipeline = proj.localDirty ? {} : state.fabricaStatus[proj.id] || {};
  const activeOpStage = pipeline.telemetry?.activeOp?.stage
    ? KEY_TO_STAGE[pipeline.telemetry.activeOp.stage]
    : null;
  if (activeOpStage) return activeOpStage;
  if (!isPreparationReady(proj) && pipeline.research?.present && pipeline.research.status === 'drafting') {
    return 'investigacion';
  }
  if (!isPreparationReady(proj)) return 'textos';
  if (pipeline.render?.status === 'running' || studioCut(pipeline)) return 'postproduccion';
  if (pipeline.stages?.some(s=>s.id==='production'&&s.status==='ready')) return 'postproduccion';
  if (pipeline.episodeOverview?.presenter && pipeline.flow?.status==='ready' && pipeline.flow.scenes?.length && !getCurrentFinalVideo(proj)) return 'produccion';
  if (pipeline.stages?.some(s=>s.id==='direction'&&s.status==='ready')) return 'documentos';
  return 'historia';
}

function syncAdaptiveStageLayout(proj = getActiveProject(), sectionName = state.activeSection) {
  if (!studioBentoGrid) return;
  const stage = STAGE_ORDER.includes(sectionName) ? sectionName : 'textos';
  const isDirty = Boolean(proj?.localDirty);
  const scenesSpec = !proj || isDirty ? [] : Array.isArray(proj.blueprint?.escenas) ? proj.blueprint.escenas : [];
  const savedScenes = !proj || isDirty ? [] : Array.isArray(proj.calibration?.scenes) ? proj.calibration.scenes : [];
  const hasScenes = scenesSpec.length > 0 || savedScenes.length > 0;
  const sources = proj && !isDirty ? collectMonitorSources(proj) : [];
  const hasMediaSources = sources.length > 0;
  const hasVisualMonitor = sources.some(
    (s) =>
      ['final', 'preview', 'base', 'cover', 'custom'].includes(s.key) ||
      (s.key === 'scenes' && (s.scenes || []).some((sc) => Boolean(sc.syncUrl || sc.flowUrl))),
  );

  let hasMonitor = false;
  let hasInspector = false;
  let hasTimeline = false;

  if (stage === 'investigacion') {
    hasMonitor = false;
    hasInspector = false;
    hasTimeline = false;
  } else if (stage === 'textos') {
    const showContinuousFeed = isPreparationReady(proj) && hasScenes && state.manualMasterEditorOpen[proj.id] !== true;
    hasMonitor = hasVisualMonitor;
    hasInspector = hasScenes && !showContinuousFeed;
    hasTimeline = hasScenes;
  } else if (stage === 'historia') {
    hasMonitor = hasVisualMonitor;
    hasInspector = false;
    hasTimeline = hasScenes;
  } else if (stage === 'flow') {
    hasMonitor = hasMediaSources;
    hasInspector = hasScenes;
    hasTimeline = hasScenes;
  } else if (stage === 'produccion') {
    hasMonitor = hasMediaSources;
    hasInspector = false;
    hasTimeline = hasScenes;
  } else if (stage === 'documentos') {
    hasMonitor = hasVisualMonitor || hasMediaSources;
    hasInspector = hasScenes && hasVisualMonitor;
    hasTimeline = hasScenes;
  } else if (stage === 'postproduccion') {
    hasMonitor = hasVisualMonitor || hasMediaSources;
    hasInspector = false;
    hasTimeline = hasScenes;
  }

  studioBentoGrid.setAttribute('data-active-stage', stage);
  studioBentoGrid.setAttribute('data-has-monitor', hasMonitor ? 'true' : 'false');
  studioBentoGrid.setAttribute('data-has-inspector', hasInspector ? 'true' : 'false');
  studioBentoGrid.setAttribute('data-has-timeline', hasTimeline ? 'true' : 'false');
  studioBentoGrid.setAttribute('data-has-scenes', hasScenes ? 'true' : 'false');

  if (!hasMonitor && state.monitorExpanded) {
    setMonitorExpanded(false);
  }
}

function applyActiveStageTab(activeSectionName) {
  const normalized = STAGE_ORDER.includes(activeSectionName) ? activeSectionName : 'textos';
  state.activeSection = normalized;
  const activeIdx = STAGE_ORDER.indexOf(normalized);

  for (const sec of STAGE_ORDER) {
    const isSel = sec === normalized;
    const panel = STAGE_PANELS_BY_NAME[sec] || document.getElementById(`ws-panel-${sec}`);
    if (panel) panel.hidden = !isSel;

    const tab = document.getElementById(`wf-step-${sec}`);
    if (tab) {
      tab.setAttribute('aria-selected', isSel ? 'true' : 'false');
      tab.setAttribute('tabindex', isSel ? '0' : '-1');
      tab.classList.toggle('is-active', isSel);
    }
  }

  if (toggleMasterScriptBtn) {
    toggleMasterScriptBtn.hidden = normalized !== 'textos';
  }

  if (workbenchStageKicker) {
    workbenchStageKicker.textContent = STAGE_KICKERS[normalized] || 'PASO 1 DE 6';
  }
  if (workbenchStageTitle) {
    workbenchStageTitle.textContent = STAGE_FULL_TITLES[normalized] || normalized;
  }
  if (workbenchPrevStageBtn) {
    workbenchPrevStageBtn.disabled = activeIdx <= 0;
  }
  if (workbenchNextStageBtn) {
    workbenchNextStageBtn.disabled = activeIdx < 0 || activeIdx >= STAGE_ORDER.length - 1;
  }
  syncAdaptiveStageLayout(getActiveProject(), normalized);
}

function syncStageDisclosure(proj, { forceSection = null } = {}) {
  if (!proj) return;
  const recommended = computeRecommendedStage(proj);
  const prevAuto = state.lastAutoStageByProject[proj.id] || null;

  if (forceSection && STAGE_ORDER.includes(forceSection)) {
    if (!prevAuto) state.lastAutoStageByProject[proj.id] = recommended;
    applyActiveStageTab(forceSection);
    return;
  }

  if (prevAuto !== recommended) {
    state.lastAutoStageByProject[proj.id] = recommended;
    if (document.activeElement !== bpTextInput) {
      applyActiveStageTab(recommended);
      return;
    }
  }

  applyActiveStageTab(state.activeSection);
}

studioStageTablist?.addEventListener?.('keydown', (event) => {
  const keys = ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const tabs = STAGE_ORDER.map((s) => document.getElementById(`wf-step-${s}`)).filter(Boolean);
  if (!tabs.length) return;
  const currentIdx = Math.max(
    0,
    tabs.findIndex((t) => t === document.activeElement || t.getAttribute('aria-selected') === 'true'),
  );
  let nextIdx = currentIdx;
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
    nextIdx = (currentIdx + 1) % tabs.length;
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
    nextIdx = (currentIdx - 1 + tabs.length) % tabs.length;
  } else if (event.key === 'Home') {
    nextIdx = 0;
  } else if (event.key === 'End') {
    nextIdx = tabs.length - 1;
  }
  event.preventDefault();
  tabs.forEach((t, i) => t.setAttribute('tabindex', i === nextIdx ? '0' : '-1'));
  tabs[nextIdx]?.focus?.();
});

studioStageTablist?.addEventListener?.('focusout', (event) => {
  if (studioStageTablist.contains?.(event.relatedTarget)) return;
  for (const sec of STAGE_ORDER) {
    const tab = document.getElementById(`wf-step-${sec}`);
    tab?.setAttribute('tabindex', sec === state.activeSection ? '0' : '-1');
  }
});

workbenchPrevStageBtn?.addEventListener?.('click', () => {
  const idx = STAGE_ORDER.indexOf(state.activeSection);
  if (idx > 0) switchWorkspaceSection(STAGE_ORDER[idx - 1]);
});

workbenchNextStageBtn?.addEventListener?.('click', () => {
  const idx = STAGE_ORDER.indexOf(state.activeSection);
  if (idx >= 0 && idx < STAGE_ORDER.length - 1) switchWorkspaceSection(STAGE_ORDER[idx + 1]);
});

toggleMasterScriptBtn?.addEventListener?.('click', () => {
  const proj = getActiveProject();
  if (!proj || !masterScriptEditorPanel) return;
  const nextOpen = masterScriptEditorPanel.hidden;
  state.manualMasterEditorOpen[proj.id] = nextOpen;
  masterScriptEditorPanel.hidden = !nextOpen;
  const voiceReadyBanner = document.getElementById('voice-ready-compact-banner');
  if (voiceReadyBanner) voiceReadyBanner.hidden = nextOpen || !isPreparationReady(proj);
  const voiceContinuousPanelEl = document.getElementById('voice-continuous-script-panel');
  if (voiceContinuousPanelEl) voiceContinuousPanelEl.hidden = nextOpen || !isPreparationReady(proj);
  syncAdaptiveStageLayout(proj, state.activeSection);
  if (nextOpen) bpTextInput?.focus?.();
});

topbarRenderCtaBtn?.addEventListener?.('click', () => {
  const startBtn = document.getElementById('start-postproduction-btn');
  if (startBtn && !startBtn.disabled) {
    switchWorkspaceSection('postproduccion');
    startBtn.click?.();
  } else {
    switchWorkspaceSection('postproduccion');
  }
});

sceneDetailEditBtn?.addEventListener?.('click', () => {
  const proj = getActiveProject();
  if (!proj) return;
  switchWorkspaceSection('textos');
  state.manualMasterEditorOpen[proj.id] = true;
  if (masterScriptEditorPanel) masterScriptEditorPanel.hidden = false;
  const voiceReadyBanner = document.getElementById('voice-ready-compact-banner');
  if (voiceReadyBanner) voiceReadyBanner.hidden = true;
  const voiceContinuousPanelEl = document.getElementById('voice-continuous-script-panel');
  if (voiceContinuousPanelEl) voiceContinuousPanelEl.hidden = true;
  syncAdaptiveStageLayout(proj, state.activeSection);
  bpTextInput?.focus?.();
});

sceneDetailPlayWavBtn?.addEventListener?.('click', () => {
  const proj = getActiveProject();
  if (!proj) return;
  const num = Number(state.selectedSceneByProject[proj.id] || 1);
  selectMonitorScene(num, 'wav', true);
});

detailPrevSceneBtn?.addEventListener?.('click', () => {
  const proj = getActiveProject();
  const total = Math.max(proj?.blueprint?.escenas?.length || 0, proj?.calibration?.scenes?.length || 0);
  if (!proj || total <= 1) return;
  const cur = Number(state.selectedSceneByProject[proj.id] || 1);
  const next = Math.max(1, cur - 1);
  const take = getSelectedCurrentTake(proj, String(next));
  selectMonitorScene(next, take?.syncedVideoUrl ? 'sync' : 'wav', false);
});

detailNextSceneBtn?.addEventListener?.('click', () => {
  const proj = getActiveProject();
  const total = Math.max(proj?.blueprint?.escenas?.length || 0, proj?.calibration?.scenes?.length || 0);
  if (!proj || total <= 1) return;
  const cur = Number(state.selectedSceneByProject[proj.id] || 1);
  const next = Math.min(total, cur + 1);
  const take = getSelectedCurrentTake(proj, String(next));
  selectMonitorScene(next, take?.syncedVideoUrl ? 'sync' : 'wav', false);
});

sceneDetailEmotionSelect?.addEventListener?.('change', () => {
  if (sceneDetailApplyEmotionBtn) sceneDetailApplyEmotionBtn.hidden = false;
});

sceneDetailApplyEmotionBtn?.addEventListener?.('click', async () => {
  const proj = getActiveProject();
  const scNum = Number(state.selectedSceneByProject[proj?.id] || 0);
  const emotion = String(sceneDetailEmotionSelect?.value || 'normal').toLowerCase();
  if (!proj?.id || !scNum) return;
  sceneDetailApplyEmotionBtn.disabled = true;
  startLiveProgressPolling({
    mode: 'blueprint',
    projectId: proj.id,
    initialTitle: `Regenerando Escena ${scNum} (${emotion.toUpperCase()})...`,
    initialDetail: `Sintetizando voz clonada 1.0x...`,
  });
  try {
    const res = await fetch('/api/smart-blueprint/scene-emotion', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: proj.id,
        sceneNumber: scNum,
        emotion,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `No se pudo actualizar la Escena ${scNum}.`);
    if (Array.isArray(data.projects)) state.projects = data.projects;
    const updated = getActiveProject();
    if (updated) {
      renderUnifiedProductionSection(updated);
      updateTopbarAndFlowStepper();
      selectMonitorScene(scNum, 'wav', true);
    }
  } catch (err) {
    showToast(ttsFeedback, err.message || 'Error al cambiar tono vocal.', 'error');
  } finally {
    stopLiveProgressPolling(true);
    sceneDetailApplyEmotionBtn.disabled = false;
  }
});

document.addEventListener?.('click', async (event) => {
  const copyBtn = event.target?.closest?.('[data-copy-prompt]');
  if (!copyBtn) return;
  const targetId = copyBtn.getAttribute('data-copy-prompt');
  const promptEl = targetId ? document.getElementById(targetId) : null;
  const rawText = String(promptEl?.textContent || '').trim();
  if (!rawText) return;
  try {
    await navigator.clipboard.writeText(rawText);
    const prev = copyBtn.textContent;
    copyBtn.textContent = '✓ Copiado';
    setTimeout(() => {
      copyBtn.textContent = prev;
    }, 1400);
  } catch {}
});

// ============================================================================
// MONITOR VERTICAL 9:16 UNIFICADO (FUENTE ÚNICA AUDIOVISUAL SIN DESFASE)
// ============================================================================
let lastMonitorSceneStripSignature = '';

const timelinePlayToggleBtn = document.getElementById('timeline-play-toggle-btn');
const timelinePlayIcon = document.getElementById('timeline-play-icon');
const timelineTransportTime = document.getElementById('timeline-transport-time');
const timelineScrubSlider = document.getElementById('timeline-scrub-slider');
const timelineMuteBtn = document.getElementById('timeline-mute-btn');
const timelinePlaybackScope = document.getElementById('timeline-playback-scope');
const voicePlayAllBtn = document.getElementById('voice-play-all-btn');
const voiceContinuousList = document.getElementById('voice-continuous-script-list');
let isUserScrubbingTimeline = false;
let pendingContinuousSeek = null;
let voicePrefetchAudio = null;
let lastVoiceContinuousSig = '';

function isSceneMediaActive(proj) {
  if (!proj || proj.localDirty) return false;
  const sel = state.monitorSelectionByProject[proj.id];
  if (sel?.key) return sel.key === 'scenes';
  return Boolean(
    ttsOutputPlayer &&
      studioMonitorAudioStage &&
      !studioMonitorAudioStage.hidden &&
      ttsOutputPlayer.getAttribute('src'),
  );
}

function isContinuousScenePlayback(proj) {
  if (!proj || proj.localDirty || !state.continuousVoiceMode) return false;
  if (!isSceneMediaActive(proj)) return false;
  return computeSceneStartOffsetsSec(proj).length > 1;
}

function prefetchNextSceneWav(proj, currentSceneNum) {
  if (!proj || proj.localDirty || typeof Audio !== 'function') return;
  const entries = collectSceneEntriesForMonitor(proj);
  const nextEntry = entries.find((e) => e.sceneNum > Number(currentSceneNum) && e.wavUrl);
  if (!nextEntry?.wavUrl) return;
  try {
    if (!voicePrefetchAudio) {
      voicePrefetchAudio = new Audio();
      voicePrefetchAudio.preload = 'auto';
    }
    if (voicePrefetchAudio.getAttribute?.('src') !== nextEntry.wavUrl) {
      voicePrefetchAudio.src = nextEntry.wavUrl;
      voicePrefetchAudio.load?.();
    }
  } catch {}
}

function syncPlaybackScopeUi(proj) {
  if (!timelinePlaybackScope) return;
  const multiScene = Boolean(proj && !proj.localDirty && isSceneMediaActive(proj) && computeSceneStartOffsetsSec(proj).length > 1);
  timelinePlaybackScope.hidden = !multiScene;
  if (!multiScene) return;
  const curScope = state.continuousVoiceMode ? 'all' : 'scene';
  timelinePlaybackScope.querySelectorAll?.('[data-playback-scope]')?.forEach?.((btn) => {
    const isAct = btn.getAttribute('data-playback-scope') === curScope;
    btn.classList?.toggle?.('is-active', isAct);
    btn.setAttribute?.('aria-pressed', isAct ? 'true' : 'false');
  });
}

function syncVoiceContinuousLiveState(proj, {
  sceneNum = 1,
  localSec = 0,
  localDur = 0,
  globalSec = 0,
  totalSec = 0,
  isPlaying = false,
  scrollIntoView = false,
} = {}) {
  if (!proj || proj.localDirty) return;
  const offsets = computeSceneStartOffsetsSec(proj);
  const fullDur = totalSec || (offsets.at(-1)?.endSec || 0);
  const curOff = offsets.find((o) => o.sceneNum === Number(sceneNum)) || offsets[0] || { startSec: 0, dur: localDur };
  const resolvedGlobal = Math.max(0, Math.min(fullDur || 0, globalSec || (curOff.startSec + localSec)));
  const pct = localDur > 0 ? Math.max(0, Math.min(100, (localSec / localDur) * 100)) : 0;

  if (voicePlayAllBtn) {
    voicePlayAllBtn.setAttribute?.('aria-pressed', isPlaying ? 'true' : 'false');
    if (isPlaying) {
      voicePlayAllBtn.textContent = `⏸ Pausar · ${formatTimecodeMmSs(resolvedGlobal, { floor: true })} / ${formatTimecodeMmSs(fullDur)}`;
    } else {
      voicePlayAllBtn.textContent = fullDur > 0
        ? `▶ Escuchar todo (${formatTimecodeMmSs(fullDur)})`
        : '▶ Escuchar todo';
    }
  }

  if (voiceContinuousList) {
    voiceContinuousList.querySelectorAll?.('[data-voice-row]')?.forEach?.((row) => {
      const rNum = Number(row.getAttribute('data-voice-row') || 0);
      const isAct = rNum === Number(sceneNum);
      const isPlayed = state.continuousVoiceMode && rNum < Number(sceneNum);
      row.classList?.toggle?.('is-active', isAct);
      row.classList?.toggle?.('is-played', isPlayed);
      row.style?.setProperty?.('--row-progress', isAct ? `${pct.toFixed(1)}%` : '0%');
      const playBtn = row.querySelector?.('[data-voice-play-scene]');
      if (playBtn) {
        playBtn.textContent = isAct && isPlaying ? '⏸' : '▶';
      }
      if (isAct && scrollIntoView) {
        row.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      }
    });
  }

  if (studioTimelineTrack) {
    studioTimelineTrack.querySelectorAll?.('[data-timeline-scene]')?.forEach?.((btn) => {
      const bNum = Number(btn.getAttribute('data-timeline-scene') || 0);
      const isAct = bNum === Number(sceneNum);
      const isPlayed = state.continuousVoiceMode && bNum < Number(sceneNum);
      btn.classList?.toggle?.('is-active', isAct);
      btn.classList?.toggle?.('is-played', isPlayed);
      btn.style?.setProperty?.('--block-progress', isAct ? `${pct.toFixed(1)}%` : '0%');
    });
  }
}


function getActiveMonitorMedia(fallbackDurationSec = 0) {
  if (studioMonitorVideo && !studioMonitorVideo.hidden && studioMonitorVideo.getAttribute('src')) {
    return { kind: 'dom', el: studioMonitorVideo, fallbackDur: fallbackDurationSec };
  }
  if (ttsOutputPlayer && studioMonitorAudioStage && !studioMonitorAudioStage.hidden && ttsOutputPlayer.getAttribute('src')) {
    return { kind: 'dom', el: ttsOutputPlayer, fallbackDur: fallbackDurationSec };
  }
  return { kind: null, el: null, fallbackDur: 0 };
}

function getSelectedSceneDurationHint() {
  const proj = getActiveProject();
  if (!proj || proj.localDirty) return 0;
  const sel = state.monitorSelectionByProject[proj.id];
  if (sel?.key === 'scenes') {
    const sc = (proj.blueprint?.escenas || []).find((s) => Number(s.escena) === Number(sel.sceneNum));
    return Number(sc?.duracion_seg || 0);
  }
  if (sel?.key === 'base') {
    return Number(getCurrentFinalVideo(proj)?.durationSec || 0);
  }
  if (sel?.key === 'final' || sel?.key === 'preview') {
    const edDur = Number(state.fabricaStatus[proj.id]?.episodeOverview?.editorialSummary?.durationSec || 0);
    return edDur || Number(getCurrentFinalVideo(proj)?.durationSec || 0);
  }
  return 0;
}

function computeSceneStartOffsetsSec(proj) {
  const escenas = Array.isArray(proj?.blueprint?.escenas) ? proj.blueprint.escenas : [];
  let acc = 0;
  return escenas.map((sc, idx) => {
    const num = Number(sc?.escena || idx + 1);
    const dur = Math.max(0, Number(sc?.duracion_seg || 0));
    const startSec = acc;
    acc += dur;
    return { sceneNum: num, startSec, endSec: acc, dur };
  });
}

function syncPlayheadHighlights(proj, currentSec) {
  if (!proj || proj.localDirty) return;
  state.livePlayheadSecByProject[proj.id] = currentSec;
  const sel = state.monitorSelectionByProject[proj.id];
  const isFullTimeline = ['base', 'preview', 'final'].includes(sel?.key || '');
  if (isFullTimeline) {
    const offsets = computeSceneStartOffsetsSec(proj);
    const hit = offsets.find((o) => currentSec >= o.startSec && currentSec < o.endSec - 0.02) || offsets.at(-1);
    if (hit && state.selectedSceneByProject[proj.id] !== hit.sceneNum) {
      state.selectedSceneByProject[proj.id] = hit.sceneNum;
      document.querySelectorAll?.('[data-scene-row]')?.forEach?.((row) => {
        const isSel = Number(row.getAttribute('data-scene-row')) === hit.sceneNum;
        row.classList?.toggle?.('is-selected-monitor', isSel);
      });
    }
    document.querySelectorAll?.('[data-timeline-cut-sec]')?.forEach?.((btn) => {
      const s = Number(btn.getAttribute('data-timeline-cut-sec') || 0);
      const e = Number(btn.getAttribute('data-timeline-cut-end') || 0);
      btn.classList?.toggle?.('is-active', currentSec >= s && currentSec < e);
    });
    document.querySelectorAll?.('[data-direction-cut-sec]')?.forEach?.((btn) => {
      const s = Number(btn.getAttribute('data-direction-cut-sec') || 0);
      const e = Number(btn.getAttribute('data-direction-cut-end') || 0);
      btn.classList?.toggle?.('is-active', currentSec >= s && currentSec < e);
    });
    renderSceneDetailCard(proj, { playheadSec: currentSec });
  }
}

function syncSliderCssVars(sliderEl, val, minVal, maxVal) {
  if (!sliderEl) return;
  sliderEl.style?.setProperty?.('--attr-min', String(minVal));
  sliderEl.style?.setProperty?.('--attr-max', String(maxVal));
  sliderEl.style?.setProperty?.('--control-value', String(val));
}

function syncTimelineTransportUi() {
  const proj = getActiveProject();
  syncPlaybackScopeUi(proj);
  const hintDur = getSelectedSceneDurationHint();
  const activeMedia = getActiveMonitorMedia(hintDur);
  if (!activeMedia.el) {
    if (timelinePlayToggleBtn) timelinePlayToggleBtn.disabled = true;
    if (timelinePlayIcon) timelinePlayIcon.textContent = '▶';
    if (timelineTransportTime) timelineTransportTime.textContent = '0:00 / 0:00';
    if (timelineScrubSlider) {
      timelineScrubSlider.disabled = true;
      timelineScrubSlider.min = '0';
      timelineScrubSlider.max = '100';
      timelineScrubSlider.value = '0';
      timelineScrubSlider.setAttribute('aria-valuetext', '0:00 de 0:00');
      syncSliderCssVars(timelineScrubSlider, 0, 0, 100);
    }
    if (monitorExpandedPlayBtn) monitorExpandedPlayBtn.disabled = true;
    if (monitorExpandedPlayIcon) monitorExpandedPlayIcon.textContent = '▶';
    if (monitorStepBackBtn) monitorStepBackBtn.disabled = true;
    if (monitorStepFwdBtn) monitorStepFwdBtn.disabled = true;
    if (monitorExpandedTime) monitorExpandedTime.textContent = '0:00 / 0:00';
    if (monitorExpandedScrub) {
      monitorExpandedScrub.disabled = true;
      monitorExpandedScrub.min = '0';
      monitorExpandedScrub.max = '100';
      monitorExpandedScrub.value = '0';
      monitorExpandedScrub.setAttribute('aria-valuetext', '0:00 de 0:00');
      syncSliderCssVars(monitorExpandedScrub, 0, 0, 100);
    }
    if (proj) {
      const selNum = Number(state.selectedSceneByProject[proj.id] || 1);
      syncVoiceContinuousLiveState(proj, { sceneNum: selNum, localSec: 0, localDur: 0, isPlaying: false });
    }
    return;
  }

  let totalSec = 0;
  let curSec = 0;
  let isPlaying = false;
  let isEnded = false;
  let isMuted = false;
  let frameTag = '';

  if (activeMedia.el) {
    const el = activeMedia.el;
    const rawDur = Number(el.duration);
    const localDur = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : Math.max(0, hintDur);
    const localEnded = Boolean(el.ended);
    const localCur =
      localEnded && localDur > 0
        ? localDur
        : Math.max(0, Math.min(localDur || 0, Number(el.currentTime) || 0));
    isPlaying = Boolean(el.paused === false && !el.ended);
    isMuted = Boolean(el.muted);

    if (proj && isContinuousScenePlayback(proj)) {
      const offsets = computeSceneStartOffsetsSec(proj);
      const selNum = Number(state.monitorSelectionByProject[proj.id]?.sceneNum || state.selectedSceneByProject[proj.id] || 1);
      const curOff = offsets.find((o) => o.sceneNum === selNum) || offsets[0] || { startSec: 0, dur: localDur, sceneNum: selNum };
      const globalTotal = offsets.at(-1)?.endSec || localDur;
      const globalCur = Math.min(globalTotal, curOff.startSec + localCur);
      const isLastScene = selNum >= (offsets.at(-1)?.sceneNum || selNum);
      totalSec = globalTotal;
      curSec = localEnded && isLastScene ? globalTotal : globalCur;
      isEnded = localEnded && isLastScene;
      syncVoiceContinuousLiveState(proj, {
        sceneNum: selNum,
        localSec: localCur,
        localDur: localDur || curOff.dur,
        globalSec: curSec,
        totalSec: globalTotal,
        isPlaying,
      });
    } else {
      totalSec = localDur;
      curSec = localCur;
      isEnded = localEnded;
      if (proj && el === studioMonitorVideo) {
        syncPlayheadHighlights(proj, curSec);
      }
      if (proj && isSceneMediaActive(proj)) {
        const selNum = Number(state.monitorSelectionByProject[proj.id]?.sceneNum || state.selectedSceneByProject[proj.id] || 1);
        syncVoiceContinuousLiveState(proj, {
          sceneNum: selNum,
          localSec: localCur,
          localDur,
          isPlaying,
        });
      }
    }
  }

  if (timelinePlayToggleBtn) timelinePlayToggleBtn.disabled = false;
  if (timelinePlayIcon) timelinePlayIcon.textContent = isPlaying ? '⏸' : '▶';
  if (monitorExpandedPlayBtn) monitorExpandedPlayBtn.disabled = false;
  if (monitorExpandedPlayIcon) monitorExpandedPlayIcon.textContent = isPlaying ? '⏸' : '▶';
  if (monitorStepBackBtn) monitorStepBackBtn.disabled = totalSec <= 0;
  if (monitorStepFwdBtn) monitorStepFwdBtn.disabled = totalSec <= 0;

  const curText = formatTimecodeMmSs(curSec, { floor: !isEnded });
  const totText = formatTimecodeMmSs(totalSec);
  if (timelineTransportTime) {
    timelineTransportTime.textContent = `${curText} / ${totText}`;
  }
  if (monitorExpandedTime) {
    monitorExpandedTime.textContent = `${curText} / ${totText}${frameTag}`;
  }
  const safeMax = totalSec > 0 ? Number(totalSec.toFixed(2)) : 100;
  [timelineScrubSlider, monitorExpandedScrub].forEach((slider) => {
    if (!slider || isUserScrubbingTimeline) return;
    slider.disabled = totalSec <= 0;
    slider.min = '0';
    slider.max = String(safeMax);
    slider.value = String(Number(curSec.toFixed(2)));
    slider.setAttribute('aria-valuetext', `${curText} de ${totText}`);
    syncSliderCssVars(slider, curSec, 0, safeMax);
  });
  if (timelineMuteBtn) {
    timelineMuteBtn.classList?.toggle?.('is-muted', isMuted);
  }
  if (monitorExpandedMuteBtn) {
    monitorExpandedMuteBtn.classList?.toggle?.('is-muted', isMuted);
  }
}

function toggleActiveMonitorPlayback() {
  const proj = getActiveProject();
  const activeMedia = getActiveMonitorMedia(getSelectedSceneDurationHint());
  const el = activeMedia.el;
  if (!el) return;
  if (el.paused || el.ended) {
    if (proj && isContinuousScenePlayback(proj) && el.ended) {
      const offsets = computeSceneStartOffsetsSec(proj);
      const sel = state.monitorSelectionByProject[proj.id];
      const curNum = Number(sel?.sceneNum || 1);
      if (offsets.length > 1 && curNum >= offsets.at(-1).sceneNum) {
        selectMonitorScene(offsets[0].sceneNum, sel?.subMode || 'wav', true);
        syncVoiceContinuousLiveState(proj, { sceneNum: offsets[0].sceneNum, isPlaying: true, scrollIntoView: true });
        return;
      }
    }
    el.play?.().catch?.(() => {});
    if (proj && isContinuousScenePlayback(proj)) {
      prefetchNextSceneWav(proj, Number(state.monitorSelectionByProject[proj.id]?.sceneNum || 1));
    }
  } else {
    el.pause?.();
  }
  syncTimelineTransportUi();
}

function toggleActiveMonitorMute() {
  const nextMuted = !(ttsOutputPlayer?.muted || studioMonitorVideo?.muted);
  if (ttsOutputPlayer) ttsOutputPlayer.muted = nextMuted;
  if (studioMonitorVideo) studioMonitorVideo.muted = nextMuted;
  syncTimelineTransportUi();
}

function stepActiveMonitorFrames(deltaFrames) {
  const delta = Number(deltaFrames) || 0;
  if (!delta) return;
  const activeMedia = getActiveMonitorMedia(getSelectedSceneDurationHint());
  const proj = getActiveProject();
  const el = activeMedia.el;
  if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
  el.pause?.();
  const nextSec = Math.max(0, Math.min(el.duration, (Number(el.currentTime) || 0) + delta / 24));
  el.currentTime = nextSec;
  if (proj && el === studioMonitorVideo) syncPlayheadHighlights(proj, nextSec);
  syncTimelineTransportUi();
}

function handleScrubInput(sliderEl) {
  if (!sliderEl) return;
  isUserScrubbingTimeline = true;
  const val = Math.max(0, Number(sliderEl.value) || 0);
  const maxVal = Math.max(1, Number(sliderEl.max) || 100);
  [timelineScrubSlider, monitorExpandedScrub].forEach((other) => {
    if (!other) return;
    if (other !== sliderEl) other.value = String(val);
    syncSliderCssVars(other, val, 0, maxVal);
  });
  const label = `${formatTimecodeMmSs(val, { floor: val < maxVal - 0.05 })} / ${formatTimecodeMmSs(maxVal)}`;
  if (timelineTransportTime) timelineTransportTime.textContent = label;
  if (monitorExpandedTime) monitorExpandedTime.textContent = label;
  const activeMedia = getActiveMonitorMedia(maxVal);
  const proj = getActiveProject();
  if (activeMedia.el && proj && isContinuousScenePlayback(proj)) {
    const offsets = computeSceneStartOffsetsSec(proj);
    const target = offsets.find((o) => val >= o.startSec && val < o.endSec - 0.01) || offsets.at(-1);
    if (target) {
      const localSec = Math.max(0, Math.min(Math.max(0, target.dur - 0.02), val - target.startSec));
      const sel = state.monitorSelectionByProject[proj.id];
      const curNum = Number(sel?.sceneNum || state.selectedSceneByProject[proj.id] || 1);
      if (target.sceneNum === curNum) {
        if (Number.isFinite(activeMedia.el.duration) && activeMedia.el.duration > 0) {
          activeMedia.el.currentTime = Math.min(activeMedia.el.duration, localSec);
        } else {
          pendingContinuousSeek = { projectId: proj.id, sceneNum: target.sceneNum, sec: localSec };
        }
        syncVoiceContinuousLiveState(proj, {
          sceneNum: curNum,
          localSec,
          localDur: target.dur,
          globalSec: val,
          totalSec: maxVal,
          isPlaying: activeMedia.el.paused === false && !activeMedia.el.ended,
        });
      } else {
        const wasPlaying = activeMedia.el.paused === false && !activeMedia.el.ended;
        pendingContinuousSeek = { projectId: proj.id, sceneNum: target.sceneNum, sec: localSec };
        selectMonitorScene(target.sceneNum, sel?.subMode || 'wav', wasPlaying);
        syncVoiceContinuousLiveState(proj, {
          sceneNum: target.sceneNum,
          localSec,
          localDur: target.dur,
          globalSec: val,
          totalSec: maxVal,
          isPlaying: wasPlaying,
          scrollIntoView: true,
        });
      }
    }
  } else if (activeMedia.el && Number.isFinite(activeMedia.el.duration) && activeMedia.el.duration > 0) {
    activeMedia.el.currentTime = Math.min(activeMedia.el.duration, val);
  }
}

let monitorWindowExpanded = false;
let monitorExpandReturnFocusEl = null;

function isMonitorNativeFullscreen() {
  return Boolean(
    typeof document !== 'undefined' &&
      studioMonitorCard &&
      document.fullscreenElement === studioMonitorCard,
  );
}

function isMonitorFocusedView() {
  return monitorWindowExpanded || isMonitorNativeFullscreen();
}

function setMonitorBackgroundInert(isInert) {
  const bgNodes = [
    document.querySelector?.('.workspace-topbar'),
    document.querySelector?.('.studio-left-rail'),
    document.getElementById('workspace-main'),
    document.getElementById('scene-detail-card'),
    document.getElementById('studio-timeline-deck'),
  ];
  bgNodes.forEach((node) => {
    if (!node) return;
    if (isInert) {
      node.setAttribute?.('inert', '');
    } else {
      node.removeAttribute?.('inert');
    }
  });
}

function syncMonitorExpandedUi() {
  const nativeFs = isMonitorNativeFullscreen();
  const expanded = monitorWindowExpanded || nativeFs;
  studioMonitorCard?.classList?.toggle?.('is-expanded', monitorWindowExpanded);
  projectWorkspaceView?.classList?.toggle?.('has-monitor-expanded', monitorWindowExpanded);
  if (monitorExpandedBar) monitorExpandedBar.hidden = !expanded;
  monitorExpandBtn?.setAttribute?.('aria-pressed', String(monitorWindowExpanded));
  monitorFullscreenBtn?.setAttribute?.('aria-pressed', String(nativeFs));
  setMonitorBackgroundInert(monitorWindowExpanded && !nativeFs);
  if (expanded) {
    if (monitorExpandedContext && sceneDetailContextPill) {
      monitorExpandedContext.hidden = sceneDetailContextPill.hidden;
      monitorExpandedContext.textContent = sceneDetailContextPill.textContent;
    }
    syncTimelineTransportUi();
  }
}

function setMonitorExpanded(nextExpanded, { triggerEl = null, returnFocus = false } = {}) {
  const target = Boolean(nextExpanded);
  if (target && triggerEl) {
    monitorExpandReturnFocusEl = triggerEl;
  }
  monitorWindowExpanded = target;
  if (!target && isMonitorNativeFullscreen()) {
    try {
      document.exitFullscreen?.()?.catch?.(() => {});
    } catch {}
  }
  syncMonitorExpandedUi();
  if (target) {
    monitorExitExpandedBtn?.focus?.();
  } else if (returnFocus) {
    monitorExpandReturnFocusEl?.focus?.();
    monitorExpandReturnFocusEl = null;
  }
}

async function toggleMonitorFullscreen(triggerEl = monitorFullscreenBtn) {
  if (!studioMonitorCard) return;
  if (isMonitorNativeFullscreen()) {
    monitorWindowExpanded = false;
    try {
      await document.exitFullscreen?.();
    } catch {}
    syncMonitorExpandedUi();
    triggerEl?.focus?.();
    return;
  }
  monitorExpandReturnFocusEl = triggerEl || monitorFullscreenBtn;
  if (typeof studioMonitorCard.requestFullscreen === 'function') {
    try {
      await studioMonitorCard.requestFullscreen();
      monitorWindowExpanded = false;
      syncMonitorExpandedUi();
      return;
    } catch {
      // Fallback limpio a modo ampliado en ventana si el navegador bloquea Fullscreen API
    }
  }
  setMonitorExpanded(!monitorWindowExpanded, { triggerEl, returnFocus: !monitorWindowExpanded });
}

timelinePlayToggleBtn?.addEventListener?.('click', toggleActiveMonitorPlayback);
monitorExpandedPlayBtn?.addEventListener?.('click', toggleActiveMonitorPlayback);
studioMonitorAudioStage?.addEventListener?.('click', toggleActiveMonitorPlayback);
studioMonitorVideo?.addEventListener?.('click', toggleActiveMonitorPlayback);
timelineMuteBtn?.addEventListener?.('click', toggleActiveMonitorMute);
monitorExpandedMuteBtn?.addEventListener?.('click', toggleActiveMonitorMute);
monitorStepBackBtn?.addEventListener?.('click', () => stepActiveMonitorFrames(-1));
monitorStepFwdBtn?.addEventListener?.('click', () => stepActiveMonitorFrames(1));

const MONITOR_GUIDE_MODES = ['off', 'tiktok', 'reels', 'shorts'];
const MONITOR_GUIDE_SPECS = {
  off: { label: 'Libre', badge: '' },
  tiktok: {
    label: 'TikTok',
    badge: 'GUÍA TIKTOK · SOLO VISOR',
    zones: [
      { cls: 'monitor-guide-zone', style: 'top:0;left:0;right:0;height:6.77%;' },
      { cls: 'monitor-guide-zone is-rail', style: 'top:34%;right:0;width:12.96%;height:47.25%;' },
      { cls: 'monitor-guide-zone', style: 'bottom:0;left:0;right:0;height:18.75%;' },
      { cls: 'monitor-guide-zone is-safe-frame', style: 'top:6.77%;left:5.93%;right:12.96%;bottom:18.75%;' },
    ],
  },
  reels: {
    label: 'Reels',
    badge: 'GUÍA REELS + 4:5 · SOLO VISOR',
    zones: [
      { cls: 'monitor-guide-zone', style: 'top:0;left:0;right:0;height:7.55%;' },
      { cls: 'monitor-guide-zone is-rail', style: 'top:38%;right:0;width:14.81%;height:42%;' },
      { cls: 'monitor-guide-zone', style: 'bottom:0;left:0;right:0;height:20%;' },
      { cls: 'monitor-guide-zone is-grid-crop', style: 'top:14.84%;left:0;right:0;bottom:14.84%;' },
    ],
  },
  shorts: {
    label: 'Shorts',
    badge: 'GUÍA SHORTS · SOLO VISOR',
    zones: [
      { cls: 'monitor-guide-zone', style: 'top:0;left:0;right:0;height:7.29%;' },
      { cls: 'monitor-guide-zone is-rail', style: 'top:36%;right:0;width:17.78%;height:42.12%;' },
      { cls: 'monitor-guide-zone', style: 'bottom:0;left:0;right:0;height:21.88%;' },
      { cls: 'monitor-guide-zone is-safe-frame', style: 'top:7.29%;left:5.55%;right:17.78%;bottom:21.88%;' },
    ],
  },
};
let monitorGuideMode = 'off';

function setMonitorGuideMode(nextMode) {
  const mode = MONITOR_GUIDE_MODES.includes(nextMode) ? nextMode : 'off';
  monitorGuideMode = mode;
  const spec = MONITOR_GUIDE_SPECS[mode] || MONITOR_GUIDE_SPECS.off;
  const active = mode !== 'off';
  if (monitorGuideBtn) {
    monitorGuideBtn.setAttribute?.('data-guide-mode', mode);
    monitorGuideBtn.setAttribute?.('aria-pressed', String(active));
    monitorGuideBtn.setAttribute?.(
      'aria-label',
      `Guías de plataforma: ${spec.label} (clic para alternar Libre, TikTok, Reels, Shorts)`,
    );
  }
  if (monitorGuideLabel) {
    monitorGuideLabel.textContent = spec.label;
  }
  if (monitorSafeGuides) {
    monitorSafeGuides.hidden = !active;
    monitorSafeGuides.setAttribute?.('data-guide-mode', mode);
    monitorSafeGuides.innerHTML = active
      ? `<span class="monitor-guide-badge">${spec.badge}</span>${(spec.zones || [])
          .map((z) => `<div class="${z.cls}" style="${z.style}"></div>`)
          .join('')}`
      : '';
  }
}

function cycleMonitorGuideMode() {
  const idx = MONITOR_GUIDE_MODES.indexOf(monitorGuideMode);
  const next = MONITOR_GUIDE_MODES[(idx + 1) % MONITOR_GUIDE_MODES.length];
  setMonitorGuideMode(next);
}

monitorGuideBtn?.addEventListener?.('click', cycleMonitorGuideMode);

monitorExpandBtn?.addEventListener?.('click', () => {
  setMonitorExpanded(!monitorWindowExpanded, {
    triggerEl: monitorExpandBtn,
    returnFocus: monitorWindowExpanded,
  });
});

monitorFullscreenBtn?.addEventListener?.('click', () => {
  toggleMonitorFullscreen(monitorFullscreenBtn);
});

monitorExitExpandedBtn?.addEventListener?.('click', () => {
  setMonitorExpanded(false, { returnFocus: true });
});

studioMonitorViewport?.addEventListener?.('dblclick', (event) => {
  if (event?.target?.closest?.('button, input, a')) return;
  toggleMonitorFullscreen(monitorFullscreenBtn);
});

document.addEventListener?.('fullscreenchange', () => {
  if (!isMonitorNativeFullscreen() && !monitorWindowExpanded) {
    syncMonitorExpandedUi();
    monitorExpandReturnFocusEl?.focus?.();
    monitorExpandReturnFocusEl = null;
  } else {
    syncMonitorExpandedUi();
  }
});

document.addEventListener?.('keydown', (event) => {
  if (!event || event.metaKey || event.ctrlKey || event.altKey) return;
  const tag = String(event.target?.tagName || '').toUpperCase();
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || event.target?.isContentEditable) {
    if (event.key === 'Escape' && isMonitorFocusedView()) {
      event.preventDefault();
      setMonitorExpanded(false, { returnFocus: true });
    }
    return;
  }
  const workspaceOpen = Boolean(projectWorkspaceView && !projectWorkspaceView.hidden);
  if (!workspaceOpen) return;

  if (event.key === 'Escape' && monitorWindowExpanded) {
    event.preventDefault();
    setMonitorExpanded(false, { returnFocus: true });
    return;
  }
  if ((event.key === 'f' || event.key === 'F') && !document.querySelector?.('dialog[open]')) {
    event.preventDefault();
    toggleMonitorFullscreen(monitorFullscreenBtn);
    return;
  }
  if (!isMonitorFocusedView()) return;
  if (event.key === ' ') {
    event.preventDefault();
    toggleActiveMonitorPlayback();
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    stepActiveMonitorFrames(event.shiftKey ? -10 : -1);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    stepActiveMonitorFrames(event.shiftKey ? 10 : 1);
  }
});

timelineScrubSlider?.addEventListener?.('input', () => handleScrubInput(timelineScrubSlider));
monitorExpandedScrub?.addEventListener?.('input', () => handleScrubInput(monitorExpandedScrub));
[timelineScrubSlider, monitorExpandedScrub].forEach((slider) => {
  slider?.addEventListener?.('change', () => {
    isUserScrubbingTimeline = false;
    syncTimelineTransportUi();
  });
});

function handleContinuousMediaEnded(mediaEl) {
  const proj = getActiveProject();
  if (!proj || !isContinuousScenePlayback(proj)) return;
  const activeMedia = getActiveMonitorMedia(getSelectedSceneDurationHint());
  if (activeMedia.el !== mediaEl) return;
  const sel = state.monitorSelectionByProject[proj.id];
  const curNum = Number(sel?.sceneNum || state.selectedSceneByProject[proj.id] || 1);
  const offsets = computeSceneStartOffsetsSec(proj);
  const nextOff = offsets.find((o) => o.sceneNum > curNum);
  if (!nextOff) {
    syncTimelineTransportUi();
    return;
  }
  selectMonitorScene(nextOff.sceneNum, sel?.subMode || 'wav', true);
  syncVoiceContinuousLiveState(proj, {
    sceneNum: nextOff.sceneNum,
    localSec: 0,
    localDur: nextOff.dur,
    globalSec: nextOff.startSec,
    totalSec: offsets.at(-1)?.endSec || 0,
    isPlaying: true,
    scrollIntoView: true,
  });
  prefetchNextSceneWav(proj, nextOff.sceneNum);
}

function applyPendingContinuousSeek(mediaEl) {
  if (!pendingContinuousSeek || !mediaEl) return;
  const proj = getActiveProject();
  if (!proj || proj.id !== pendingContinuousSeek.projectId) {
    pendingContinuousSeek = null;
    return;
  }
  const curNum = Number(state.monitorSelectionByProject[proj.id]?.sceneNum || state.selectedSceneByProject[proj.id] || 1);
  if (curNum !== pendingContinuousSeek.sceneNum) return;
  const targetSec = Math.max(0, pendingContinuousSeek.sec);
  pendingContinuousSeek = null;
  if (Number.isFinite(mediaEl.duration) && mediaEl.duration > 0) {
    mediaEl.currentTime = Math.min(mediaEl.duration, targetSec);
  } else {
    mediaEl.currentTime = targetSec;
  }
}

timelinePlaybackScope?.addEventListener?.('click', (event) => {
  const btn = event.target?.closest?.('[data-playback-scope]');
  if (!btn) return;
  const scope = btn.getAttribute('data-playback-scope');
  state.continuousVoiceMode = scope !== 'scene';
  syncTimelineTransportUi();
});

voicePlayAllBtn?.addEventListener?.('click', () => {
  const proj = getActiveProject();
  if (!proj || proj.localDirty) return;
  state.continuousVoiceMode = true;
  const offsets = computeSceneStartOffsetsSec(proj);
  if (!offsets.length) return;
  const activeMedia = getActiveMonitorMedia(getSelectedSceneDurationHint());
  const sel = state.monitorSelectionByProject[proj.id];
  const isPlayingWav = Boolean(activeMedia.el && isSceneMediaActive(proj) && activeMedia.el.paused === false && !activeMedia.el.ended);
  if (isPlayingWav) {
    activeMedia.el.pause?.();
    syncTimelineTransportUi();
    return;
  }
  const curNum = Number(sel?.key === 'scenes' ? sel.sceneNum : state.selectedSceneByProject[proj.id] || 1);
  const atVeryEnd = Boolean(activeMedia.el?.ended && curNum >= offsets.at(-1).sceneNum);
  const startNum = atVeryEnd ? offsets[0].sceneNum : curNum;
  if (activeMedia.el && isSceneMediaActive(proj) && curNum === startNum && !atVeryEnd) {
    activeMedia.el.play?.().catch?.(() => {});
    prefetchNextSceneWav(proj, startNum);
    syncTimelineTransportUi();
    return;
  }
  selectMonitorScene(startNum, 'wav', true);
  syncVoiceContinuousLiveState(proj, {
    sceneNum: startNum,
    isPlaying: true,
    scrollIntoView: true,
  });
  prefetchNextSceneWav(proj, startNum);
});

voiceContinuousList?.addEventListener?.('click', (event) => {
  const row = event.target?.closest?.('[data-voice-row]');
  if (!row) return;
  const proj = getActiveProject();
  if (!proj || proj.localDirty) return;
  const num = Number(row.getAttribute('data-voice-row') || 1);
  const sel = state.monitorSelectionByProject[proj.id];
  const activeMedia = getActiveMonitorMedia(getSelectedSceneDurationHint());
  const isSameScenePlaying = Boolean(
    sel?.key === 'scenes' &&
      Number(sel.sceneNum) === num &&
      activeMedia.el &&
      activeMedia.el.paused === false &&
      !activeMedia.el.ended,
  );
  if (isSameScenePlaying) {
    activeMedia.el.pause?.();
    syncTimelineTransportUi();
    return;
  }
  selectMonitorScene(num, 'wav', true);
  prefetchNextSceneWav(proj, num);
});

[studioMonitorVideo, ttsOutputPlayer].forEach((mediaEl) => {
  ['play', 'pause', 'durationchange', 'timeupdate', 'volumechange'].forEach((evt) => {
    mediaEl?.addEventListener?.(evt, syncTimelineTransportUi);
  });
  mediaEl?.addEventListener?.('loadedmetadata', () => {
    applyPendingContinuousSeek(mediaEl);
    syncTimelineTransportUi();
  });
  mediaEl?.addEventListener?.('ended', () => {
    handleContinuousMediaEnded(mediaEl);
    syncTimelineTransportUi();
  });
});

function stopMonitorVideoElement() {
  if (!studioMonitorVideo) return;
  if (studioMonitorVideo.getAttribute('src')) {
    studioMonitorVideo.pause?.();
    studioMonitorVideo.removeAttribute('src');
    studioMonitorVideo.load?.();
  }
  studioMonitorVideo.hidden = true;
}

function stopMonitorAudioElement() {
  if (!ttsOutputPlayer) return;
  if (ttsOutputPlayer.getAttribute('src') || ttsOutputPlayer.src) {
    ttsOutputPlayer.pause?.();
    ttsOutputPlayer.removeAttribute('src');
    ttsOutputPlayer.src = '';
    ttsOutputPlayer.load?.();
  }
  if (studioMonitorAudioStage) studioMonitorAudioStage.hidden = true;
}

studioMonitorVideo?.addEventListener?.('play', () => {
  ttsOutputPlayer?.pause?.();
  bpRefPlayer?.pause?.();
});
ttsOutputPlayer?.addEventListener?.('play', () => {
  studioMonitorVideo?.pause?.();
  bpRefPlayer?.pause?.();
});
bpRefPlayer?.addEventListener?.('play', () => {
  studioMonitorVideo?.pause?.();
  ttsOutputPlayer?.pause?.();
});

function setActivePlayerSource(srcUrl, labelText, _downloadFileName, autoPlay = false, copyText = '', kickerText = 'VOZ 1.0x') {
  if (!ttsOutputPlayer || !srcUrl) return;
  stopMonitorVideoElement();
  if (studioMonitorImage) {
    studioMonitorImage.removeAttribute('src');
    studioMonitorImage.hidden = true;
  }
  if (studioMonitorEmpty) studioMonitorEmpty.hidden = true;
  if (studioMonitorAudioStage) studioMonitorAudioStage.hidden = false;
  if (monitorAudioKicker) monitorAudioKicker.textContent = kickerText || 'VOZ 1.0x';
  if (playerTrackLabel) playerTrackLabel.textContent = labelText || 'Audio activo';
  if (monitorAudioCopy) monitorAudioCopy.textContent = copyText || '';
  if (ttsOutputPlayer.getAttribute('src') !== srcUrl) {
    ttsOutputPlayer.setAttribute('src', srcUrl);
    ttsOutputPlayer.src = srcUrl;
  }
  if (autoPlay) {
    ttsOutputPlayer.play?.().catch?.(() => {});
  }
  syncTimelineTransportUi();
}

function collectSceneEntriesForMonitor(proj) {
  if (!proj || proj.localDirty) return [];
  const current = state.fabricaStatus[proj.id] || {};
  const flow = current.flow || {};
  const hasStoryPartition = Boolean(proj.blueprint?.storyPartition);
  const scenesSpec = Array.isArray(proj.blueprint?.escenas) ? proj.blueprint.escenas : [];
  const calScenes = hasStoryPartition ? [] : Array.isArray(proj.calibration?.scenes) ? proj.calibration.scenes : [];
  const totalCount = hasStoryPartition
    ? Math.max(scenesSpec.length, (proj.sceneWavs || []).length)
    : Math.max(scenesSpec.length, (proj.sceneWavs || []).length, (flow.scenes || []).length);
  const out = [];
  for (let i = 0; i < totalCount; i += 1) {
    const sc = scenesSpec[i] || {};
    const num = Number(sc.escena ?? i + 1);
    const sw = (proj.sceneWavs || []).find((w) => Number(w.escena) === num);
    const cal = hasStoryPartition ? null : calScenes.find((c) => Number(c?.calibratedBlock?.bloque ?? c?.escena) === num);
    const wavUrl = sw?.url || (cal?.status === 'ready' ? cal?.url : '') || '';
    const fRow = Array.isArray(flow.scenes)
      ? flow.scenes.find((r) => flow.status !== 'stale' && Number(r.scene) === num && (r.file || r.url))
      : null;
    const take = getSelectedCurrentTake(proj, String(num));
    const flowUrl = take?.origVideoUrl || (fRow ? fabricaFileUrl(proj.id, 'flow', num) : '');
    const syncUrl = take?.syncedVideoUrl || '';
    const dur = Number(sc.duracion_seg ?? sw?.duracion_seg ?? fRow?.duration ?? 0);
    const copy = String(sc.copy || cal?.calibratedBlock?.copy_bloque || fRow?.copy || '');
    if (wavUrl || flowUrl || syncUrl) {
      out.push({ sceneNum: num, dur, copy, wavUrl, flowUrl, syncUrl });
    }
  }
  return out;
}

function studioCut(pipeline) {
  const {render, preview} = pipeline || {};
  if (render?.status === 'ready' && render.url) {
    return {key: 'final', kind: 'video', label: 'Final TikTok', url: render.url, statusText: 'Listo para publicación'};
  }
  if (preview?.status === 'ready' && preview.url) {
    return {key: 'preview', kind: 'video', label: 'Video completo', url: preview.url, statusText: preview.label || 'Video terminado'};
  }
  return null;
}

function collectMonitorSources(proj) {
  if (!proj || proj.localDirty) return [];
  const current = state.fabricaStatus[proj.id] || {};
  const cut = studioCut(current);
  const rawOverview = current.episodeOverview || null;
  const overview = rawOverview && rawOverview.current !== false ? rawOverview : null;
  const baseVideo = getCurrentFinalVideo(proj);
  const sceneEntries = collectSceneEntriesForMonitor(proj);
  const sources = [];

  if (cut) sources.push(cut);
  if(overview?.animaticUrl) sources.push({key:'animatic',label:'Animático',kind:'video',url:overview.animaticUrl});
  else if(overview?.openingUrl) sources.push({key:'opening',label:'Apertura '+overview.opening,kind:'video',url:overview.openingUrl});
  if (overview?.deliverables?.coverAvailable && overview.deliverables.coverUrl) {
    sources.push({
      key: 'cover',
      label: 'Portada',
      kind: 'image',
      url: overview.deliverables.coverUrl,
    });
  }
  if (baseVideo?.url) {
    sources.push({
      key: 'base',
      label: `Montaje Base${baseVideo.durationSec ? ` (${baseVideo.durationSec}s)` : ''}`,
      kind: 'video',
      url: baseVideo.url,
    });
  }
  if (sceneEntries.length > 0) {
    const first = sceneEntries[0];
    const defaultSub = first.syncUrl ? 'sync' : first.flowUrl ? 'flow' : 'wav';
    sources.push({
      key: 'scenes',
      label: `Escenas (${sceneEntries.length})`,
      kind: defaultSub === 'wav' ? 'audio' : 'video',
      sceneNum: first.sceneNum,
      subMode: defaultSub,
      scenes: sceneEntries,
    });
  }

  return sources;
}

function selectMonitorScene(sceneNum, preferredSubMode = 'sync', autoPlay = true) {
  const proj = getActiveProject();
  if (!proj || proj.localDirty) return;
  const normalizedNum = Number(sceneNum) || 1;
  state.selectedSceneByProject[proj.id] = normalizedNum;
  state.monitorSelectionByProject[proj.id] = {
    key: 'scenes',
    sceneNum: normalizedNum,
    subMode: preferredSubMode,
  };
  renderStudioMonitor(proj, { autoPlay });
  renderSceneDetailCard(proj);
  renderStudioTimeline(proj);
  renderPreparationSection(proj);
}

function selectMonitorCustomMedia(kind, url, badgeLabel, keyHint = 'custom', autoPlay = false) {
  const proj = getActiveProject();
  if (!proj || proj.localDirty || !url) return;
  state.monitorSelectionByProject[proj.id] = { key: keyHint, kind, url, label: badgeLabel };
  renderStudioMonitor(proj, { autoPlay });
}

monitorSourceSwitcher?.addEventListener('click', (event) => {
  const btn = event.target?.closest?.('[data-monitor-src]');
  if (!btn || btn.disabled) return;
  const curProj = getActiveProject();
  if (!curProj) return;
  const key = btn.getAttribute('data-monitor-src');
  const found = collectMonitorSources(curProj).find((s) => s.key === key);
  if (!found) return;
  const prev = state.monitorSelectionByProject[curProj.id];
  if (key === 'scenes') {
    state.monitorSelectionByProject[curProj.id] = {
      key: 'scenes',
      sceneNum: prev?.sceneNum || found.sceneNum || 1,
      subMode: prev?.subMode || found.subMode || 'sync',
    };
  } else {
    state.monitorSelectionByProject[curProj.id] = found;
  }
  renderStudioMonitor(curProj, { autoPlay: true });
});

monitorScenePills?.addEventListener('click', (event) => {
  const btn = event.target?.closest?.('[data-monitor-scene-num]');
  if (!btn || btn.disabled) return;
  const curProj = getActiveProject();
  if (!curProj) return;
  const num = Number(btn.getAttribute('data-monitor-scene-num'));
  const prev = state.monitorSelectionByProject[curProj.id];
  selectMonitorScene(num, prev?.subMode || 'sync', true);
});

monitorSceneSubmode?.addEventListener('click', (event) => {
  const btn = event.target?.closest?.('[data-monitor-submode]');
  if (!btn || btn.disabled) return;
  const curProj = getActiveProject();
  if (!curProj) return;
  const sub = btn.getAttribute('data-monitor-submode');
  const prev = state.monitorSelectionByProject[curProj.id];
  selectMonitorScene(prev?.sceneNum || 1, sub, true);
});

function seekFullMonitorToSec(proj, targetSec, autoPlay = true) {
  if (!proj || proj.localDirty) return;
  const sec = Math.max(0, Number(targetSec) || 0);
  state.livePlayheadSecByProject[proj.id] = sec;
  const sources = collectMonitorSources(proj);
  const curSel = state.monitorSelectionByProject[proj.id];

  let chosen = curSel && ['final', 'preview', 'base'].includes(curSel.key)
    ? sources.find((s) => s.key === curSel.key)
    : null;
  if (!chosen) {
    const order = ['final', 'preview', 'base'];
    chosen = order.map((k) => sources.find((s) => s.key === k)).find(Boolean) || null;
  }

  if (chosen) {
    state.monitorSelectionByProject[proj.id] = chosen;
    renderStudioMonitor(proj, { autoPlay: false });
    if (studioMonitorVideo) {
      const applySeek = () => {
        try {
          studioMonitorVideo.currentTime = Math.min(Number(studioMonitorVideo.duration) || sec + 1, sec);
        } catch {}
        if (autoPlay) studioMonitorVideo.play?.().catch?.(() => {});
        syncPlayheadHighlights(proj, sec);
        syncTimelineTransportUi();
      };
      if (Number.isFinite(studioMonitorVideo.duration) && studioMonitorVideo.duration > 0) {
        applySeek();
      } else {
        studioMonitorVideo.addEventListener?.('loadedmetadata', applySeek, { once: true });
      }
    }
    return;
  }

  const offsets = computeSceneStartOffsetsSec(proj);
  const matched = offsets.find((o) => sec >= o.startSec && sec < o.endSec) || offsets[0];
  if (matched) {
    selectMonitorScene(matched.sceneNum, 'wav', autoPlay);
  }
}

function alignMonitorWithStage(proj, sectionName) {
  if (!proj || proj.localDirty) return;
  const sources = collectMonitorSources(proj);
  if (!sources.length) return;
  const findSrc = (k) => sources.find((s) => s.key === k);
  const scNum = Number(state.selectedSceneByProject[proj.id] || 1);

  if (sectionName === 'textos') {
    if (findSrc('scenes')) {
      state.monitorSelectionByProject[proj.id] = { key: 'scenes', sceneNum: scNum, subMode: 'wav' };
    }
  } else if (sectionName === 'flow') {
    if (findSrc('scenes')) {
      state.monitorSelectionByProject[proj.id] = { key: 'scenes', sceneNum: scNum, subMode: 'flow' };
    }
  } else if (sectionName === 'produccion') {
    const base = findSrc('base');
    if (base) state.monitorSelectionByProject[proj.id] = base;
    else if (findSrc('scenes')) state.monitorSelectionByProject[proj.id] = { key: 'scenes', sceneNum: scNum, subMode: 'sync' };
  } else if (sectionName === 'documentos') {
    const rem = findSrc('animatic') || findSrc('opening') || findSrc('base');
    if (rem) state.monitorSelectionByProject[proj.id] = rem;
  } else if (sectionName === 'postproduccion') {
    const post = findSrc('final') || findSrc('preview') || findSrc('animatic') || findSrc('opening') || findSrc('base');
    if (post) state.monitorSelectionByProject[proj.id] = post;
  }
}

function renderStudioMonitor(proj, { autoPlay = false, seekSec = null } = {}) {
  syncAdaptiveStageLayout(proj, state.activeSection);
  const sources = collectMonitorSources(proj);
  const savedSel = proj ? state.monitorSelectionByProject[proj.id] : null;
  let active = null;

  if (proj && !proj.localDirty && savedSel) {
    if (savedSel.key === 'scenes') {
      const scenesSource = sources.find((s) => s.key === 'scenes');
      if (scenesSource) {
        active = { ...scenesSource, sceneNum: savedSel.sceneNum, subMode: savedSel.subMode };
      }
    } else {
      const matched = sources.find((s) => s.key === savedSel.key);
      if (matched && savedSel.key !== 'custom') {
        active = matched;
      } else if (savedSel.key === 'custom' && savedSel.url) {
        active = savedSel;
      }
    }
  }
  if (!active && sources.length > 0) {
    const priority = ['final', 'preview', 'animatic', 'opening', 'base', 'scenes', 'cover'];
    active = priority.map((k) => sources.find((s) => s.key === k)).find(Boolean) || sources[0];
  }

  if (monitorSourceSwitcher) {
    const slots = [
      sources.some(s => s.key === 'preview')
        ? { key: 'preview', short: 'Video completo' }
        : { key: 'final', short: 'Final TikTok' },
      sources.some(s => s.key === 'opening')
        ? { key: 'opening', short: 'Apertura' }
        : { key: 'animatic', short: 'Animático' },
      { key: 'base', short: 'Montaje Base' },
      { key: 'scenes', short: 'Por Escena' },
      { key: 'cover', short: 'Portada' },
    ];
    const nextSignature = slots
      .map((slot) => `${slot.key}:${sources.some((s) => s.key === slot.key) ? 1 : 0}:${active?.key === slot.key ? 1 : 0}`)
      .join('|');
    if (nextSignature !== lastMonitorSwitcherSignature || !monitorSourceSwitcher.innerHTML) {
      lastMonitorSwitcherSignature = nextSignature;
      monitorSourceSwitcher.innerHTML = slots
        .map((slot) => {
          const found = sources.find((s) => s.key === slot.key);
          const isAct = active?.key === slot.key;
          return `<button type="button" class="monitor-src-btn${isAct ? ' is-active' : ''}" data-monitor-src="${slot.key}"${found ? '' : ' disabled'}>${escapeHtml(slot.short)}</button>`;
        })
        .join('');
    }
  }

  if (!active || proj?.localDirty) {
    if (monitorSceneStrip) monitorSceneStrip.hidden = true;
    if (monitorSourceBadge) {
      monitorSourceBadge.textContent = proj?.localDirty ? 'Guion sin guardar' : 'Sin señal';
    }
    stopMonitorVideoElement();
    stopMonitorAudioElement();
    if (studioMonitorImage) {
      studioMonitorImage.removeAttribute('src');
      studioMonitorImage.hidden = true;
    }
    if (studioMonitorEmpty) studioMonitorEmpty.hidden = false;
    if (monitorEmptyLabel) {
      monitorEmptyLabel.textContent = proj?.localDirty
        ? 'Guarda y recalibra el guion para actualizar la vista previa.'
        : 'Prepara la voz en el Paso 1 para activar el monitor 9:16.';
    }
    syncTimelineTransportUi();
    return;
  }

  if (active.key === 'scenes') {
    const sceneList = active.scenes || collectSceneEntriesForMonitor(proj);
    const chosenScene =
      sceneList.find((x) => x.sceneNum === Number(active.sceneNum)) || sceneList[0] || null;
    if (!chosenScene) {
      if (monitorSceneStrip) monitorSceneStrip.hidden = true;
      return;
    }
    const availMap = {
      sync: chosenScene.syncUrl,
      flow: chosenScene.flowUrl,
      wav: chosenScene.wavUrl,
    };
    const resolvedSub = availMap[active.subMode]
      ? active.subMode
      : availMap.sync
        ? 'sync'
        : availMap.flow
          ? 'flow'
          : 'wav';

    if (monitorSceneStrip) {
      monitorSceneStrip.hidden = false;
      const stripSig = `${sceneList.map((s) => `${s.sceneNum}:${Boolean(s.syncUrl)}:${Boolean(s.flowUrl)}:${Boolean(s.wavUrl)}`).join(',')}|${chosenScene.sceneNum}|${resolvedSub}`;
      if (stripSig !== lastMonitorSceneStripSignature || !monitorScenePills?.innerHTML) {
        lastMonitorSceneStripSignature = stripSig;
        if (monitorScenePills) {
          monitorScenePills.innerHTML = sceneList
            .map(
              (sc) =>
                `<button type="button" class="monitor-pill-btn${sc.sceneNum === chosenScene.sceneNum ? ' is-active' : ''}" data-monitor-scene-num="${sc.sceneNum}">Esc. ${sc.sceneNum}${sc.dur ? ` · ${sc.dur}s` : ''}</button>`,
            )
            .join('');
        }
        if (monitorSceneSubmode) {
          const subDefs = [
            { id: 'sync', label: 'Video 1.0x', ok: Boolean(chosenScene.syncUrl) },
            { id: 'flow', label: 'Flow Orig.', ok: Boolean(chosenScene.flowUrl) },
            { id: 'wav', label: 'Solo Voz WAV', ok: Boolean(chosenScene.wavUrl) },
          ];
          monitorSceneSubmode.innerHTML = subDefs
            .map(
              (sd) =>
                `<button type="button" class="monitor-pill-btn${sd.id === resolvedSub ? ' is-active' : ''}" data-monitor-submode="${sd.id}"${sd.ok ? '' : ' disabled'}>${escapeHtml(sd.label)}</button>`,
            )
            .join('');
        }
      }
    }

    const durLabel = chosenScene.dur ? ` · ${chosenScene.dur}s` : '';
    if (resolvedSub === 'wav') {
      const badge = `Escena ${chosenScene.sceneNum}${durLabel} · Voz 1.0x`;
      if (monitorSourceBadge) monitorSourceBadge.textContent = badge;
      setActivePlayerSource(
        chosenScene.wavUrl,
        badge,
        '',
        autoPlay,
        chosenScene.copy,
        `VOZ CLONADA 1.0x · ESCENA ${chosenScene.sceneNum}/${sceneList.length}`,
      );
    } else {
      const videoUrl = resolvedSub === 'sync' ? chosenScene.syncUrl : chosenScene.flowUrl;
      const subName = resolvedSub === 'sync' ? 'Sincr. 1.0x' : 'Flow Orig.';
      if (monitorSourceBadge) {
        monitorSourceBadge.textContent = `Escena ${chosenScene.sceneNum}${durLabel} · ${subName}`;
      }
      stopMonitorAudioElement();
      if (studioMonitorImage) {
        studioMonitorImage.removeAttribute('src');
        studioMonitorImage.hidden = true;
      }
      if (studioMonitorEmpty) studioMonitorEmpty.hidden = true;
      if (studioMonitorVideo) {
        studioMonitorVideo.hidden = false;
        if (studioMonitorVideo.getAttribute('src') !== videoUrl) {
          studioMonitorVideo.setAttribute('src', videoUrl);
        }
        if (autoPlay) {
          studioMonitorVideo.play?.().catch?.(() => {});
        }
      }
    }
    syncTimelineTransportUi();
    renderStudioTimeline(proj);
    return;
  }

  if (monitorSceneStrip) monitorSceneStrip.hidden = true;
  if (monitorSourceBadge) monitorSourceBadge.textContent = active.label;

  if (active.kind === 'video') {
    stopMonitorAudioElement();
    if (studioMonitorImage) {
      studioMonitorImage.removeAttribute('src');
      studioMonitorImage.hidden = true;
    }
    if (studioMonitorEmpty) studioMonitorEmpty.hidden = true;
    if (studioMonitorVideo) {
      studioMonitorVideo.hidden = false;
      if (studioMonitorVideo.getAttribute('src') !== active.url) {
        studioMonitorVideo.setAttribute('src', active.url);
      }
      if (autoPlay) {
        studioMonitorVideo.play?.().catch?.(() => {});
      }
    }
  } else if (active.kind === 'image') {
    stopMonitorVideoElement();
    stopMonitorAudioElement();
    if (studioMonitorEmpty) studioMonitorEmpty.hidden = true;
    if (studioMonitorImage) {
      const imageMode =
        active.key === 'custom' ? 'asset' : active.key === 'qa' ? 'contain' : 'cover';
      studioMonitorImage.setAttribute('data-image-mode', imageMode);
      studioMonitorImage.hidden = false;
      if (studioMonitorImage.getAttribute('src') !== active.url) {
        studioMonitorImage.setAttribute('src', active.url);
      }
    }
  }
  syncTimelineTransportUi();
  renderStudioTimeline(proj);
}

function renderStudioTimeline(proj) {
  if (!studioTimelineTrack && !timelineSummaryBadge) return;
  const scenesSpec = !proj || proj.localDirty ? [] : Array.isArray(proj.blueprint?.escenas) ? proj.blueprint.escenas : [];
  if (!scenesSpec.length) {
    if (timelineSummaryBadge) timelineSummaryBadge.textContent = '0:00';
    if (studioTimelineTrack) {
      const emptySig = `${proj?.id || 'none'}:${proj?.localDirty ? 'dirty' : 'empty'}`;
      if (lastTimelineSignature !== emptySig) {
        lastTimelineSignature = emptySig;
        studioTimelineTrack.innerHTML = `<span class="timeline-empty-hint">${
          proj?.localDirty
            ? 'Guarda y recalibra el guion para actualizar la línea de tiempo.'
            : 'Genera las escenas a 1.0x para activar los bloques de onda.'
        }</span>`;
      }
    }
    return;
  }

  const entries = collectSceneEntriesForMonitor(proj);
  const overview = !proj.localDirty ? state.fabricaStatus[proj.id]?.episodeOverview : null;
  const editorialCuts = (overview?.sequences || []).map((part,index)=>({
    startSec:part.startMs/1000,endSec:part.endMs/1000,id:String(index+1),
    mode:'sequence',modeLabel:part.intent || part.action || 'Secuencia '+(index+1)
  }));
  const activeSel = proj ? state.monitorSelectionByProject[proj.id] : null;
  const useEditorialCuts =
    editorialCuts.length > 0 &&
    (state.activeSection === 'documentos' || ['final', 'preview'].includes(activeSel?.key));

  const totalSecNum = useEditorialCuts
    ? editorialCuts.at(-1).endSec
    : scenesSpec.reduce((acc, s) => acc + Number(s.duracion_seg || 0), 0);
  if (timelineSummaryBadge) {
    timelineSummaryBadge.textContent = formatTimecodeMmSs(totalSecNum);
  }
  if (!studioTimelineTrack) return;

  const waveBarsHtml = '<span class="tl-wave-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>';
  studioTimelineTrack.classList?.toggle?.('is-dense', scenesSpec.length > 10);

  if (useEditorialCuts) {
    const playSec = Number(state.livePlayheadSecByProject[proj.id] || 0);
    const cutsSig = `${proj.id}|edcuts|${editorialCuts.map((c) => `${c.id}:${c.startSec}-${c.endSec}:${c.mode}:${c.surface || ''}:${c.transitionBoundary || ''}:${c.cut ? 1 : 0}`).join(',')}`;
    if (cutsSig !== lastTimelineSignature || !studioTimelineTrack.innerHTML) {
      lastTimelineSignature = cutsSig;
      studioTimelineTrack.innerHTML = editorialCuts
        .map((cut, idx) => {
          const dur = Math.max(0.001, Number(cut.endSec || 0) - Number(cut.startSec || 0));
          const weight = Math.max(2, Math.round(dur * 10));
          const isAct = playSec >= cut.startSec && (idx === editorialCuts.length - 1 ? playSec <= cut.endSec : playSec < cut.endSec);
          const shortTag = String(idx+1);
          const surfaceAttr = cut.surface ? ` data-cut-surface="${escapeHtml(cut.surface)}"` : '';
          const boundaryAttr = cut.transitionBoundary ? ` data-cut-boundary="${escapeHtml(cut.transitionBoundary)}"` : '';
          return `
            <button
              type="button"
              class="timeline-block-btn${isAct ? ' is-active' : ''}"
              style="flex:${weight} 1 0%"
              data-timeline-cut-sec="${cut.startSec}"
              data-timeline-cut-end="${cut.endSec}"
              data-cut-mode="${escapeHtml(cut.mode)}"${surfaceAttr}${boundaryAttr}
              aria-label="Corte ${escapeHtml(cut.id)}: ${escapeHtml(cut.modeLabel)} (${cut.startSec}s–${cut.endSec}s)${cut.surface ? ` · ${escapeHtml(cut.surface)}` : ''}${cut.transitionBoundary ? ` · ${escapeHtml(cut.transitionBoundary)}` : ''}"
            >
              <span class="tl-block-num">${escapeHtml(shortTag)}</span>
              ${waveBarsHtml}
            </button>
          `;
        })
        .join('');
    }
    return;
  }

  const selectedSceneNum =
    activeSel?.key === 'scenes'
      ? Number(activeSel.sceneNum || 1)
      : Number(state.selectedSceneByProject[proj.id] || 1);

  const sig = `${proj.id}|${selectedSceneNum}|${scenesSpec
    .map((sc, idx) => {
      const num = Number(sc.escena || idx + 1);
      const ent = entries.find((e) => e.sceneNum === num);
      return `${num}:${formatCleanSec(sc.duracion_seg || 0)}:${sc.needsFlow !== false ? 1 : 0}:${Boolean(ent?.syncUrl)}:${Boolean(ent?.flowUrl)}:${Boolean(ent?.wavUrl)}`;
    })
    .join(',')}`;

  if (sig === lastTimelineSignature && studioTimelineTrack.innerHTML) return;
  lastTimelineSignature = sig;

  studioTimelineTrack.innerHTML = scenesSpec
    .map((sc, idx) => {
      const num = Number(sc.escena || idx + 1);
      const dur = Number(sc.duracion_seg || 0);
      const ent = entries.find((e) => e.sceneNum === num);
      const weight = Math.max(2, Math.round((dur || 5) * 10));
      const isSel = selectedSceneNum === num;
      const bestMode = ent?.syncUrl ? 'sync' : ent?.flowUrl ? 'flow' : 'wav';
      return `
        <button
          type="button"
          class="timeline-block-btn${isSel ? ' is-active' : ''}"
          style="flex:${weight} 1 0%"
          data-timeline-scene="${num}"
          data-timeline-mode="${bestMode}"
          aria-label="Escena ${num} (${formatCleanSec(dur)}s)"
        >
          <span class="tl-block-num">${num}</span>
          ${waveBarsHtml}
        </button>
      `;
    })
    .join('');
}

studioTimelineTrack?.addEventListener?.('click', (event) => {
  const cutBtn = event.target?.closest?.('[data-timeline-cut-sec]');
  if (cutBtn) {
    const proj = getActiveProject();
    if (!proj || proj.localDirty) return;
    const sec = Number(cutBtn.getAttribute('data-timeline-cut-sec') || 0);
    seekFullMonitorToSec(proj, sec, true);
    return;
  }
  const segBtn = event.target?.closest?.('[data-timeline-scene]');
  if (!segBtn) return;
  const proj = getActiveProject();
  if (!proj || proj.localDirty) return;
  const num = Number(segBtn.getAttribute('data-timeline-scene') || 1);
  const prev = state.monitorSelectionByProject[proj.id];
  if (prev && ['base', 'preview', 'final'].includes(prev.key)) {
    const offsets = computeSceneStartOffsetsSec(proj);
    const target = offsets.find((o) => o.sceneNum === num);
    if (target) {
      state.selectedSceneByProject[proj.id] = num;
      seekFullMonitorToSec(proj, target.startSec, true);
      return;
    }
  }
  const mode = segBtn.getAttribute('data-timeline-mode') || 'sync';
  const alreadySelected = prev?.key === 'scenes' && Number(prev.sceneNum) === num;
  const activeMedia = getActiveMonitorMedia(getSelectedSceneDurationHint());
  const isAlreadyPlaying = Boolean(activeMedia.el && activeMedia.el.paused === false && !activeMedia.el.ended);
  if (alreadySelected && isAlreadyPlaying) {
    activeMedia.el.pause?.();
    syncTimelineTransportUi();
    return;
  }
  const autoPlay = alreadySelected || isAlreadyPlaying || state.activeSection === 'textos' || state.continuousVoiceMode;
  selectMonitorScene(num, mode, autoPlay);
  if (autoPlay && mode === 'wav') {
    prefetchNextSceneWav(proj, num);
  }
  if (state.activeSection === 'textos') {
    syncVoiceContinuousLiveState(proj, { sceneNum: num, isPlaying: autoPlay, scrollIntoView: true });
  }
});

// ============================================================================
// TELEMETRÍA POR ETAPA Y MAPA DE CUELLOS DE BOTELLA
// ============================================================================
let lastMetricsProject = null;
let lastMetricsSignature = '';
function renderWorkflowMetrics(projectId, report) {
  if (!workflowMetrics) return;
  if (lastMetricsProject !== projectId) {
    workflowMetrics.open = false;
    lastMetricsProject = projectId;
    lastMetricsSignature = '';
  }
  const signature = JSON.stringify(report ?? null);
  if (signature === lastMetricsSignature) return;
  lastMetricsSignature = signature;

  const {tokens = {}, engine = {}, models = [], operationsMs = {}, retries = {}} = report || {};
  const stages = Object.entries(report?.stages || {}).sort(([a], [b]) => a.localeCompare(b, 'es', {numeric:true}));
  const count = value => Number.isFinite(value) ? value.toLocaleString('es-PE') : '';
  const duration = value => Number.isFinite(value) ? (value > 0 && value < 1000 ? count(Math.round(value)) + ' ms' : formatDurationCompact(value)) : '';
  const sum = key => {
    const values = stages.map(([, metrics]) => metrics[key]).filter(Number.isFinite);
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  };
  const engineNames = {python:'Python', remotion:'Remotion', auto:'Automático', video:'Video', legacy:'Anterior', ffmpeg:'FFmpeg'};
  const engineName = id => Object.hasOwn(engineNames, id) ? engineNames[id] : '';
  const modelValues = key => [...new Set(models.map(model => model[key]).filter(Boolean))].join(', ');
  const section = (title, rows) => {
    const items = rows.filter(([, value]) => value).map(([label, value]) =>
      '<dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(value) + '</dd>').join('');
    return items ? '<h4>' + escapeHtml(title) + '</h4><dl>' + items + '</dl>' : '';
  };
  const partial = report?.callsWithoutUsage > 0 || report?.unfinishedCalls > 0;
  const engineLabel = engineName(engine.used) || (engineName(engine.selected) && engineName(engine.selected) + ' elegido');
  const confirmed = models.every(model => model.confirmed) && modelValues('confirmed');
  const level = confirmed || (modelValues('sent') && modelValues('sent') + ' enviado');
  workflowMetricsEngine.textContent = [engineLabel || 'Consumo', level].filter(Boolean).join(' · ');
  workflowMetricsCount.textContent = Number.isFinite(tokens.totalTokens)
    ? count(tokens.totalTokens) + (partial ? ' tokens parciales' : ' tokens') : 'Detalles';
  let body = section('Dirección', [
    ['Motor solicitado', engineName(engine.requested)], ['Motor elegido', engineName(engine.selected)],
    ['Motor utilizado', engineName(engine.used)], ['Composición', engineName(engine.compositor)], ['Modelo', modelValues('model')],
    ['Nivel solicitado', modelValues('requested')], ['Nivel enviado', modelValues('sent')],
    ['Nivel confirmado', confirmed || (models.length ? 'Sin confirmar' : '')],
  ]);
  const instructionBytes = sum('instructionBytes');
  body += section('Consumo de IA', [
    ['Tokens totales', count(tokens.totalTokens)], ['Entrada nueva', count(tokens.uncachedInputTokens)],
    ['Entrada en caché', count(tokens.cachedInputTokens)], ['Salida', count(tokens.outputTokens)],
    ['Sesiones', count(report?.sessions)], ['Intervenciones', count(sum('interventions'))],
    ['Instrucciones', instructionBytes != null ? count(instructionBytes) + ' B' : ''],
    ['Sin medición', report?.callsWithoutUsage > 0 && count(report.callsWithoutUsage)],
    ['Sin cierre', report?.unfinishedCalls > 0 && count(report.unfinishedCalls)],
  ]);
  const operations = {generation:'Generación', voice:'Voz', flow:'Flow', rehearsal:'Ensayo', excerpts:'Fragmentos',
    render:'Render', draw:'Dibujo', overlay:'Capas', encode:'Codificación', mix:'Mezcla', mux:'Ensamblaje',
    check:'Verificación', packaging:'Entrega'};
  const timing = section('Tiempo de producción', [
    ['Trabajo activo', duration(report?.activeMs)],
    ...Object.entries(operations).map(([key, label]) => [label, duration(operationsMs[key] ?? sum(key + 'Ms'))]),
  ]);
  if (timing) body += timing + '<p>Algunas tareas coinciden en el tiempo. Sus duraciones no se suman.</p>';
  body += section('Reutilización y ajustes', [
    ['Cortes reutilizados', count(sum('reused'))], ['Bases reutilizadas', count(sum('baseReused'))],
    ['Imágenes reutilizadas', count(sum('pictureReused'))], ['Mezclas reutilizadas', count(sum('mixReused'))],
    ['Ensayos retomados', count(sum('rehearsalsResumed'))],
    ['Reintentos de Ciro', count(retries.presenter)], ['Reintentos de ensayo', count(retries.rehearsal)],
    ['Correcciones', count(retries.repair)],
  ]);
  body += section('Por etapa', stages.map(([name, metrics]) => [name || 'Otras operaciones', [
    duration(metrics.wallMs), Number.isFinite(metrics.totalTokens) && count(metrics.totalTokens) + ' tokens',
    Number.isFinite(metrics.instructionBytes) && count(metrics.instructionBytes) + ' B de instrucciones',
  ].filter(Boolean).join(' · ')]));
  workflowMetrics.hidden = !body;
  workflowMetricsBody.innerHTML = body;
}

function renderTelemetryPanel(proj) {
  const current = proj ? state.fabricaStatus[proj.id] || {} : {};
  renderWorkflowMetrics(proj?.id, current.workflowMetrics);
  const tel = current.telemetry || null;
  const activeOp = tel?.activeOp || null;
  const workflow = tel?.workflow;
  const nowMs = Date.now();
  const liveOpElapsedMs = activeOp ? Math.max(0, nowMs - Number(activeOp.startedAtMs || nowMs)) : 0;

  const baseTotals = workflow ? tel.stageTotalsMs : {
    research: Number(tel?.stageTotalsMs?.research || 0),
    voice: Number(tel?.stageTotalsMs?.voice || 0),
    story: Number(tel?.stageTotalsMs?.story || 0),
    flow: Number(tel?.stageTotalsMs?.flow || 0),
    montage: Number(tel?.stageTotalsMs?.montage || 0),
    direction: Number(tel?.stageTotalsMs?.direction || 0),
    assets: Number(tel?.stageTotalsMs?.assets || 0),
    render: Number(tel?.stageTotalsMs?.render || 0),
  };

  const effectiveTotals = { ...baseTotals };
  const runningPhase = workflow ? (workflow.progress.active ? workflow.progress.phaseKey : null) : activeOp?.stage;
  const sinceSnapshot = workflow?.progress.active ? Math.max(0, nowMs - workflow.snapshotAtMs) : 0;
  if (workflow && runningPhase) {
    effectiveTotals[runningPhase] += sinceSnapshot;
  } else if (!workflow && activeOp && Object.hasOwn(effectiveTotals, activeOp.stage)) {
    effectiveTotals[activeOp.stage] += liveOpElapsedMs;
  }

  const effectiveTotalMs = Object.values(effectiveTotals).reduce((a, b) => a + b, 0);
  let bottleneckStage = null;
  let maxStageMs = 0;
  for (const [stageKey, val] of Object.entries(effectiveTotals)) {
    if (val > maxStageMs) {
      maxStageMs = val;
      bottleneckStage = stageKey;
    }
  }

  const firstStartMs = tel?.firstStartedAt ? Date.parse(tel.firstStartedAt) : NaN;
  const wallMs = workflow ? tel.wallClockDurationMs + sinceSnapshot : activeOp && Number.isFinite(firstStartMs)
    ? Math.max(effectiveTotalMs, nowMs - firstStartMs)
    : Math.max(effectiveTotalMs, Number(tel?.wallClockDurationMs || 0));
  const primaryDisplayMs = wallMs > 0 ? wallMs : effectiveTotalMs;
  const agentDurationMs = workflow
    ? tel.agentDurationMs + (workflow.agentActive ? sinceSnapshot : 0)
    : Math.max(0, wallMs - effectiveTotalMs);
  const issueCount = Number(tel?.issueCount || 0);
  const retryCount = Number(tel?.retryCount || 0);
  const failureCount = Number(tel?.failureCount || 0);
  const ta = tel?.trajectoryAudit && typeof tel.trajectoryAudit === 'object' ? tel.trajectoryAudit : null;
  const budgetViolationCount = Number(
    tel?.budgetViolationCount ?? (Array.isArray(ta?.budgetViolations) ? ta.budgetViolations.length : 0),
  );
  const isStalled = Boolean(activeOp?.stalled);

  if (telemetryTotalBadge) {
    telemetryTotalBadge.textContent = formatDurationCompact(primaryDisplayMs);
  }
  const goalPct = Math.min(100, Math.round((primaryDisplayMs / (40 * 60 * 1000)) * 100));
  if (telemetryGoalBar) {
    telemetryGoalBar.value = primaryDisplayMs > 0 ? Math.max(4, goalPct) : 0;
  }
  if (wsTotalTimePill) {
    wsTotalTimePill.hidden = false;
    wsTotalTimePill.textContent = formatDurationCompact(primaryDisplayMs);
  }
  if (telemetryAlertPill) {
    const alertParts = [];
    if (issueCount > 0) {
      const label = workflow || (failureCount > 0 && retryCount === 0)
        ? `${failureCount} ${failureCount === 1 ? 'fallo' : 'fallos'}`
        : `${issueCount} ${issueCount === 1 ? 'reintento' : 'reintentos'}`;
      alertParts.push(label);
    }
    if (budgetViolationCount > 0) {
      alertParts.push(`${budgetViolationCount} ${budgetViolationCount === 1 ? 'exceso' : 'excesos'}`);
    }
    telemetryAlertPill.hidden = alertParts.length === 0;
    if (alertParts.length > 0) {
      telemetryAlertPill.textContent = `⚠ ${alertParts.join(' · ')}`;
    }
  }
  if (telemetryClockSummary) {
    const showSummary = !!workflow || wallMs > effectiveTotalMs + 15000 || issueCount > 0 || budgetViolationCount > 0;
    telemetryClockSummary.hidden = !showSummary;
    if (workflow) {
      telemetryClockSummary.textContent =
        `Trabajo activo ${formatDurationCompact(effectiveTotalMs)} (agentes incluidos ${formatDurationCompact(agentDurationMs)})` +
        ` · Pausas ${formatDurationCompact(workflow.idleDurationMs)} · Tiempo total ${formatDurationCompact(wallMs)}` +
        ` · ${workflow.runCount} ${workflow.runCount === 1 ? 'ejecución' : 'ejecuciones'} · ${retryCount} ${retryCount === 1 ? 'reintento' : 'reintentos'}`;
    } else if (showSummary) {
      telemetryClockSummary.innerHTML = `
        <span>CLI <strong>${escapeHtml(formatDurationCompact(effectiveTotalMs))}</strong> · Agentes <strong>${escapeHtml(formatDurationCompact(agentDurationMs))}</strong> · Reloj real: <strong>${escapeHtml(formatDurationCompact(wallMs))}</strong></span>
        ${issueCount > 0 ? `<span class="telemetry-issue-pill">⚠ ${issueCount} ${issueCount === 1 ? 'reintento/corte' : 'reintentos/cortes'}</span>` : ''}
      `;
    }
  }
  if (telemetryTrajectoryDetails) {
    telemetryTrajectoryDetails.hidden = !ta;
    if (ta) {
      const violations = Array.isArray(ta.budgetViolations) ? ta.budgetViolations : [];
      const bottlenecks = Array.isArray(ta.topBottlenecks) ? ta.topBottlenecks : [];
      if (telemetryTrajectoryBadge) {
        telemetryTrajectoryBadge.textContent = violations.length > 0 ? `⚠ ${violations.length}` : '✓ OK';
        telemetryTrajectoryBadge.className = `meta-tag ${violations.length > 0 ? 'is-warn' : 'is-ok'}`;
      }
      if (telemetryTrajectoryBody) {
        const preflightLine = `Preflights: <strong>${Number(ta.preflightRuns || 0)}/4</strong>${ta.domCheckRuns ? ` · dom-check: ${Number(ta.domCheckRuns)}` : ''} · Subagentes: <strong>${Number(ta.subagentsCount || 0)}</strong>`;
        const violationsHtml = violations.length
          ? `<ul class="telemetry-trajectory-list">${violations
              .map((v) => `<li class="telemetry-trajectory-warn">⚠ ${escapeHtml(v.message || v.code)}</li>`)
              .join('')}</ul>`
          : '';
        const bottlenecksHtml = bottlenecks.length
          ? `<div class="telemetry-bottlenecks"><strong>Top cuellos de botella:</strong><ul class="telemetry-trajectory-list">${bottlenecks
              .map((b) => {
                const durPart = b.durationMs > 0 ? ` · ${formatDurationCompact(b.durationMs)}` : '';
                const turnsPart = b.plannerTurns > 0 ? ` · ${b.plannerTurns}t` : '';
                return `<li>${escapeHtml(b.role || b.kind)}${escapeHtml(durPart)}${escapeHtml(turnsPart)}</li>`;
              })
              .join('')}</ul></div>`
          : '';
        telemetryTrajectoryBody.innerHTML = `<p class="telemetry-trajectory-meta">${preflightLine}</p>${violationsHtml}${bottlenecksHtml}`;
      }
    }
  }

  if (telemetryLiveBox) {
    telemetryLiveBox.hidden = !activeOp;
    telemetryLiveBox.classList?.toggle?.('is-stalled', isStalled);
    if (activeOp) {
      if (telemetryLiveLabel) {
        telemetryLiveLabel.textContent = isStalled
          ? `⚠ Sin latido (>90s) · ${activeOp.label || activeOp.stepKey}`
          : activeOp.label || activeOp.stepKey;
      }
      if (telemetryLiveElapsed) telemetryLiveElapsed.textContent = formatClockMmSs(liveOpElapsedMs);
      if (telemetryLiveDetail) telemetryLiveDetail.textContent = activeOp.detail || '';
    }
  }

  if (!progressPollTimer) {
    if (activeOp) {
      setGlobalHeaderActivity(
        `${STAGE_SHORT_NAMES[activeOp.stage] || ''} · ${activeOp.label || activeOp.stepKey}`.trim(),
        null,
        formatClockMmSs(liveOpElapsedMs),
      );
    } else {
      hideGlobalHeaderActivity();
    }
  }

  // Actualizar tiempos a la derecha de cada etapa en el Pipeline izquierdo
  for (const sec of STAGE_ORDER) {
    const key = STAGE_TO_KEY[sec];
    const ms = (effectiveTotals[key] || 0) + (key === 'direction' ? effectiveTotals.animaticReview || 0 : 0)
      + (key === 'render' ? effectiveTotals.review || 0 : 0);
    const isRunning = activeOp?.stage === key;
    const wfTime = document.getElementById(`wf-time-${sec}`);
    const sumTime = document.getElementById(`stage-time-${sec}`);
    if (wfTime) {
      wfTime.hidden = false;
      wfTime.textContent = isRunning
        ? formatClockMmSs(liveOpElapsedMs)
        : ms > 0
          ? formatDurationCompact(ms)
          : '—';
    }
    if (sumTime) {
      sumTime.hidden = ms <= 0 && !isRunning;
      sumTime.textContent = isRunning ? `● ${formatClockMmSs(liveOpElapsedMs)}` : `⏱ ${formatDurationCompact(ms)}`;
    }
  }

  if (telemetryStagesList) {
    const includeResearch = (effectiveTotals.research || 0) > 0 || activeOp?.stage === 'research';
    const includeAssets = (effectiveTotals.assets || 0) > 0 || activeOp?.stage === 'assets';
    const names = workflow ? {
      research: 'Guion y verificación', voice: 'Voz', flow: 'Presentador',
      direction: effectiveTotals.animaticReview ? 'Dirección y animático' : 'Dirección creativa', animaticReview: 'Revisión del animático',
      production: 'Acabado', review: 'Revisión final', render: 'Entrega',
    } : STAGE_SHORT_NAMES;
    const stageKeys = workflow ? Object.keys(names).filter(key => effectiveTotals[key] || key === runningPhase) : [
      ...(includeResearch ? ['research'] : []),
      'voice',
      'story',
      'flow',
      'montage',
      'direction',
      ...(includeAssets ? ['assets'] : []),
      'render',
    ];
    const stagesSig = stageKeys
      .map((key) => {
        const ms = effectiveTotals[key] || 0;
        const pct = effectiveTotalMs > 0 ? Math.round((ms / effectiveTotalMs) * 100) : 0;
        const isRunning = runningPhase === key ? 1 : 0;
        const isBottleneck = bottleneckStage === key && effectiveTotalMs > 0 && !isRunning ? 1 : 0;
        const stageDone =
          current.stages?.find((s) => s.id === key)?.status === 'ready' && !proj?.localDirty ? 1 : 0;
        return `${key}:${formatDurationCompact(ms)}:${pct}:${isRunning}:${isBottleneck}:${stageDone}`;
      })
      .join('|');
    if (stagesSig !== lastTelemetryStagesSignature || !telemetryStagesList.innerHTML) {
      lastTelemetryStagesSignature = stagesSig;
      telemetryStagesList.innerHTML = stageKeys
        .map((key) => {
          const ms = effectiveTotals[key] || 0;
          const pct = effectiveTotalMs > 0 && ms > 0 ? Math.max(1, Math.round((ms / effectiveTotalMs) * 100)) : 0;
          const isRunning = runningPhase === key;
          const isBottleneck = bottleneckStage === key && effectiveTotalMs > 0 && !isRunning;
          const stageDone =
            current.stages?.find((s) => s.id === key)?.status === 'ready' && !proj?.localDirty;
          const rowCls = [
            'telemetry-stage-row',
            isRunning ? 'is-running' : '',
            isBottleneck ? 'is-bottleneck' : '',
            stageDone ? 'is-done' : '',
          ]
            .filter(Boolean)
            .join(' ');
          const indeterminate = isRunning && baseTotals[key] === 0 && effectiveTotalMs < 1500;
          return `
            <div class="${rowCls}" data-telemetry-stage="${key}">
              <span class="telemetry-stage-name">
                <span>${escapeHtml(names[key])}${workflow ? ' · ' + escapeHtml(formatDurationCompact(ms)) : ''}</span>
                ${isBottleneck ? '<span class="bottleneck-badge">Mayor demora</span>' : ''}
              </span>
              <progress
                class="studio-progress"
                max="100"
                ${indeterminate ? '' : `value="${ms > 0 ? Math.max(6, pct) : 0}"`}
                aria-label="Proporción de tiempo en ${escapeHtml(names[key])}"
              ></progress>
              <span class="telemetry-stage-pct">${ms > 0 || isRunning ? `${pct}%` : '—'}</span>
            </div>
          `;
        })
        .join('');
    }
  }

  const steps = Array.isArray(tel?.steps) ? [...tel.steps].reverse().slice(0, 16) : [];
  if (telemetryStepsCount) telemetryStepsCount.textContent = String(tel?.steps?.length || 0);
  if (telemetryStepsDetails) telemetryStepsDetails.hidden = steps.length === 0;
  if (telemetryStepsList) {
    const stepsSig = `${proj?.id || ''}:${tel?.steps?.length || 0}:${steps[0]?.stepKey || ''}:${steps[0]?.durationMs || 0}:${steps[0]?.status || ''}`;
    if (stepsSig !== lastTelemetryStepsSignature || !telemetryStepsList.innerHTML) {
      lastTelemetryStepsSignature = stepsSig;
      const listHtml = steps.length
        ? steps
            .map((st) => {
              const icon = st.status === 'ok' ? '✓' : st.status === 'failed' ? '✕' : '⚠';
              const detailPart = st.detail ? ` · ${st.detail}` : '';
              return `<li class="telemetry-step-item"><span class="telemetry-step-label">${icon} ${escapeHtml(st.label || st.stepKey)}${escapeHtml(detailPart)}</span><span class="telemetry-step-dur">${escapeHtml(formatDurationCompact(st.durationMs || 0))}</span></li>`;
            })
            .join('')
        : '<li class="telemetry-step-item"><span class="telemetry-step-label">Sin comandos registrados aún</span></li>';
      telemetryStepsList.innerHTML = listHtml;
    }
  }

  ensureLiveClockTicker(Boolean(activeOp));
}

function ensureLiveClockTicker(shouldRun) {
  if (!shouldRun) {
    if (state.liveClockTimer) {
      clearInterval(state.liveClockTimer);
      state.liveClockTimer = null;
    }
    return;
  }
  if (state.liveClockTimer) return;
  state.liveClockTimer = setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    const proj = getActiveProject();
    if (!proj) {
      ensureLiveClockTicker(false);
      return;
    }
    renderTelemetryPanel(proj);
  }, 1000);
}

// ============================================================================
// RENDERIZADO DE LAS 5 ETAPAS E INSIGNIAS PROGRESIVAS
// ============================================================================
function formatTimecodeMmSs(secVal, { floor = false } = {}) {
  const raw = Math.max(0, Number(secVal) || 0);
  const s = floor ? Math.floor(raw + 1e-6) : Math.round(raw);
  const m = Math.floor(s / 60);
  const rem = String(s % 60).padStart(2, '0');
  return `${m}:${rem}`;
}

function getProjectBlockRangeLabel(proj) {
  if (proj?.blueprint?.storyPartition?.presenterVersion === 1) return '4–15s enteros';
  const pol = proj?.calibration?.calibrationPolicy || {};
  const mode = pol.packingMode || pol.strategy || '';
  if (mode === 'continuous-flow-13-15s') return '13–15s';
  if (mode === 'continuous-flow-8-11s') return '8–11s';
  return '4–15s enteros';
}

function buildHumanSceneTitle(sc, b, plan, index, totalCount, hasBookendBody) {
  if (hasBookendBody) {
    return formatSceneBookendLabel(sc, b, plan, index, totalCount, true);
  }
  const num = Number(sc?.escena || b?.bloque || plan?.bloque || index + 1);
  if (index === 0) return 'Hook';
  if (totalCount > 1 && index === totalCount - 1) return 'Cierre / CTA';
  const rawRole = String(sc?.rol || b?.rol || sc?.titulo || '').trim();
  if (rawRole && !/^escena\s+\d+$/i.test(rawRole)) {
    return rawRole.charAt(0).toUpperCase() + rawRole.slice(1);
  }
  return `Escena ${num}`;
}

function renderSceneDetailCard(proj, { playheadSec = null } = {}) {
  if (!sceneDetailCopyBox) return;
  const hasStoryPartition = Boolean(proj?.blueprint?.storyPartition);
  const scenesSpec = proj?.blueprint?.escenas || [];
  const savedScenes = hasStoryPartition ? [] : proj?.calibration?.scenes || [];
  const totalCount = hasStoryPartition ? scenesSpec.length : Math.max(scenesSpec.length, savedScenes.length);

  if (!proj || totalCount === 0) {
    if (detailSceneCounter) detailSceneCounter.textContent = '00 / 00';
    if (detailPrevSceneBtn) detailPrevSceneBtn.disabled = true;
    if (detailNextSceneBtn) detailNextSceneBtn.disabled = true;
    if (sceneDetailHeading) sceneDetailHeading.textContent = 'Guion y Voz de Escena 01';
    if (sceneDetailContextPill) sceneDetailContextPill.hidden = true;
    sceneDetailCopyBox.textContent = 'Genera las escenas desde el guion para inspeccionar cada bloque aquí.';
    if (sceneDetailMeta) sceneDetailMeta.textContent = '0s · 0 palabras';
    if (sceneDetailTailBadge) {
      sceneDetailTailBadge.hidden = true;
      sceneDetailTailBadge.setAttribute('data-tail-state', 'idle');
      sceneDetailTailBadge.textContent = 'Cola —';
    }
    if (sceneDetailToneBadge) sceneDetailToneBadge.textContent = 'Tono: Normal';
    if (sceneDetailApplyEmotionBtn) sceneDetailApplyEmotionBtn.hidden = true;
    if (sceneDetailVisualInfo) sceneDetailVisualInfo.textContent = 'Sin escenas generadas aún.';
    return;
  }

  const chosenNum = Math.min(totalCount, Math.max(1, Number(state.selectedSceneByProject[proj.id] || 1)));
  state.selectedSceneByProject[proj.id] = chosenNum;
  const padNum = String(chosenNum).padStart(2, '0');
  const padTotal = String(totalCount).padStart(2, '0');
  const sc = scenesSpec[chosenNum - 1] || {};
  const b = hasStoryPartition ? {} : savedScenes[chosenNum - 1]?.calibratedBlock || {};
  const needsFlow = (sc.needsFlow ?? b.needsFlow) !== false;
  const copy = String(sc.copy || b.copy_bloque || sc.copy_original || '').trim();
  const dur = Number(sc.duracion_seg ?? b.duracion_seg ?? 0);
  const words = copy ? copy.split(/\s+/).filter(Boolean).length : 0;
  const emotion = String(sc.emocion_principal || b.emocion_principal || 'normal').toLowerCase();
  const emotionLabels = {
    normal: 'Normal',
    susurrando: 'Susurrando',
    triste: 'Triste',
    alegre: 'Alegre',
    riendo: 'Riendo',
    gritando: 'Énfasis',
  };
  const rawFinVoz = hasStoryPartition ? sc.tiempos_voz_seg?.fin_voz : (b.fin_voz_seg ?? sc.tiempos_voz_seg?.fin_voz);
  const finVozSec = rawFinVoz !== undefined && rawFinVoz !== null && Number.isFinite(Number(rawFinVoz)) ? Number(rawFinVoz) : null;
  const scTailProp = sc.tiempos_voz_seg?.pausa_final ?? sc.tiempos_voz_seg?.pausa_final_seg;
  const rawTail = needsFlow
    ? ((hasStoryPartition ? scTailProp : b.pausa_final_seg) ??
      scTailProp ??
      (finVozSec !== null && dur > 0 ? Math.max(0, dur - finVozSec) : null))
    : null;
  const tailSec = rawTail !== undefined && rawTail !== null && Number.isFinite(Number(rawTail)) ? Number(rawTail) : null;

  if (detailSceneCounter) detailSceneCounter.textContent = `${padNum} / ${padTotal}`;
  if (detailPrevSceneBtn) detailPrevSceneBtn.disabled = chosenNum <= 1;
  if (detailNextSceneBtn) detailNextSceneBtn.disabled = chosenNum >= totalCount;

  const overview = !proj.localDirty ? state.fabricaStatus[proj.id]?.episodeOverview : null;
  const effectiveSec = playheadSec !== null
    ? Number(playheadSec)
    : Number(state.livePlayheadSecByProject[proj.id] ?? NaN);
  const cuts = Array.isArray(overview?.editorialSummary?.cuts) ? overview.editorialSummary.cuts : [];
  const beats = Array.isArray(overview?.story?.beats) ? overview.story.beats : [];

  let contextLabel = '';
  let contextualAction = '';
  if (Number.isFinite(effectiveSec) && ['historia', 'documentos', 'postproduccion'].includes(state.activeSection)) {
    const activeCut = cuts.find((c, i) => effectiveSec >= c.startSec && (i === cuts.length - 1 ? effectiveSec <= c.endSec : effectiveSec < c.endSec));
    const activeBeat = beats.find((bt, i) => effectiveSec >= bt.startSec && (i === beats.length - 1 ? effectiveSec <= bt.endSec : effectiveSec < bt.endSec));
    const parts = [];
    if (activeCut) {
      const cutExtras = [activeCut.surface, activeCut.transitionBoundary].filter(Boolean);
      parts.push(
        cutExtras.length > 0
          ? `${activeCut.id} · ${activeCut.modeLabel} [${cutExtras.join(' · ')}]`
          : `${activeCut.id} · ${activeCut.modeLabel}`,
      );
    }
    if (activeBeat) {
      parts.push(`Beat ${activeBeat.index}: ${activeBeat.title}`);
      contextualAction = activeBeat.visualAction || '';
    }
    contextLabel = parts.join(' · ');
  }
  if (sceneDetailContextPill) {
    sceneDetailContextPill.hidden = !contextLabel;
    sceneDetailContextPill.textContent = contextLabel;
  }
  if (monitorExpandedContext) {
    monitorExpandedContext.hidden = !contextLabel;
    monitorExpandedContext.textContent = contextLabel;
  }

  if (sceneDetailHeading) {
    sceneDetailHeading.textContent = ['historia', 'documentos', 'postproduccion'].includes(state.activeSection)
      ? `Inspector · Escena ${padNum}`
      : `Guion y Voz de Escena ${padNum}`;
  }
  sceneDetailCopyBox.textContent = contextualAction
    ? `${copy || ''}\n— Visual: ${contextualAction}`.trim()
    : copy || 'Sin texto disponible.';
  if (sceneDetailMeta) {
    sceneDetailMeta.textContent =
      finVozSec !== null
        ? `${formatCleanSec(dur)}s · Voz ${finVozSec.toFixed(2)}s · ${words} pal.`
        : `${formatCleanSec(dur)}s · ${words} palabras`;
  }
  if (sceneDetailTailBadge) {
    if (!needsFlow) {
      sceneDetailTailBadge.hidden = false;
      sceneDetailTailBadge.setAttribute('data-tail-state', 'ok');
      sceneDetailTailBadge.textContent = 'Modo: visual · Sin Flow';
    } else if (tailSec !== null) {
      const isOk = tailSec <= 0.5;
      sceneDetailTailBadge.hidden = false;
      sceneDetailTailBadge.setAttribute('data-tail-state', isOk ? 'ok' : 'warn');
      sceneDetailTailBadge.textContent = isOk ? `Cola ${tailSec.toFixed(2)}s ✓` : `Cola ${tailSec.toFixed(2)}s > 0.50s`;
    } else {
      sceneDetailTailBadge.hidden = true;
      sceneDetailTailBadge.setAttribute('data-tail-state', 'idle');
    }
  }
  if (sceneDetailToneBadge) {
    sceneDetailToneBadge.textContent = `Tono: ${emotionLabels[emotion] || emotion}`;
  }
  if (sceneDetailEmotionSelect) {
    sceneDetailEmotionSelect.value = emotion;
  }
  if (sceneDetailApplyEmotionBtn) {
    sceneDetailApplyEmotionBtn.hidden = true;
  }
  if (sceneDetailVisualInfo) {
    const take = getSelectedCurrentTake(proj, String(chosenNum));
    sceneDetailVisualInfo.textContent = take?.syncedVideoUrl
      ? `✓ Toma sincronizada 1.0x lista para Escena ${chosenNum}.`
      : `Voz WAV 1.0x lista.`;
  }
}

function renderPreparationSection(proj) {
  if (!proj) return;
  const ready = isPreparationReady(proj);
  const calibration = proj.localDirty ? { ...(proj.calibration || {}), status: 'stale' } : proj.calibration;
  const legacy = !calibration;
  const hasStoryPartition = Boolean(proj.blueprint?.storyPartition);
  const savedScenes = hasStoryPartition ? [] : calibration?.scenes || [];
  const blueprintScenes = proj.blueprint?.escenas || [];
  const plannedScenes = hasStoryPartition ? [] : calibration?.plan?.bloques || [];
  const count = hasStoryPartition && blueprintScenes.length > 0
    ? blueprintScenes.length
    : Math.max(savedScenes.length, plannedScenes.length, blueprintScenes.length);
  const readyCount = legacy || hasStoryPartition
    ? blueprintScenes.length
    : savedScenes.filter((scene) => scene?.status === 'ready').length;
  const totalSecVal = formatCleanSec(
    blueprintScenes.reduce((acc, s) => acc + Number(s?.duracion_seg || 0), 0),
  );

  if (centerScenesTabLabel) {
    centerScenesTabLabel.textContent = `${count} ${count === 1 ? 'Escena' : 'Escenas'}`;
  }
  const queueDurLabel = document.getElementById('queue-duration-label');
  if (queueDurLabel) {
    queueDurLabel.textContent = `· ${totalSecVal}s`;
  }
  const queueEmptyState = document.getElementById('queue-empty-state');
  if (queueEmptyState) {
    queueEmptyState.hidden = count > 0 || Boolean(calibration);
  }

  const voiceReadyBanner = document.getElementById('voice-ready-compact-banner');
  const voiceReadySummaryText = document.getElementById('voice-ready-summary-text');
  const voiceContinuousPanelEl = document.getElementById('voice-continuous-script-panel');
  const voiceContinuousListEl = document.getElementById('voice-continuous-script-list');
  const manualPref = state.manualMasterEditorOpen[proj.id];
  const shouldShowEditor = !ready || count === 0 || manualPref === true;
  if (masterScriptEditorPanel) {
    masterScriptEditorPanel.hidden = !shouldShowEditor;
  }

  let totalWords = 0;
  let maxTailSec = null;
  const offsets = computeSceneStartOffsetsSec(proj);
  const totalSecNum = offsets.at(-1)?.endSec || blueprintScenes.reduce((acc, s) => acc + Number(s?.duracion_seg || 0), 0);
  const emotionLabels = {
    normal: 'Normal',
    susurrando: 'Susurrando',
    triste: 'Triste',
    alegre: 'Alegre',
    riendo: 'Riendo',
    gritando: 'Énfasis',
  };

  for (let i = 0; i < count; i += 1) {
    const sc = blueprintScenes[i] || {};
    const b = hasStoryPartition ? {} : savedScenes[i]?.calibratedBlock || {};
    const txt = String(sc.copy || b.copy_bloque || sc.copy_original || '').trim();
    if (txt) totalWords += txt.split(/\s+/).filter(Boolean).length;
    if ((sc.needsFlow ?? b.needsFlow) === false) continue;
    const dur = Number(sc.duracion_seg ?? b.duracion_seg ?? 0);
    const rawFin = hasStoryPartition ? sc.tiempos_voz_seg?.fin_voz : (b.fin_voz_seg ?? sc.tiempos_voz_seg?.fin_voz);
    const finSec = rawFin !== undefined && rawFin !== null && Number.isFinite(Number(rawFin)) ? Number(rawFin) : null;
    const scTailVal = sc.tiempos_voz_seg?.pausa_final ?? sc.tiempos_voz_seg?.pausa_final_seg;
    const rawTail = (hasStoryPartition ? scTailVal : b.pausa_final_seg) ??
      scTailVal ??
      (finSec !== null && dur > 0 ? Math.max(0, dur - finSec) : null);
    if (rawTail !== undefined && rawTail !== null && Number.isFinite(Number(rawTail))) {
      const tVal = Number(rawTail);
      maxTailSec = maxTailSec === null ? tVal : Math.max(maxTailSec, tVal);
    }
  }

  if (voiceReadyBanner) {
    voiceReadyBanner.hidden = !ready || shouldShowEditor;
    if (ready && voiceReadySummaryText) {
      const tailSummary = maxTailSec !== null
        ? ` · Cola máx ${maxTailSec.toFixed(2)}s ${maxTailSec <= 0.5 ? '✓' : '⚠'}`
        : '';
      voiceReadySummaryText.textContent = `${count} bloques · ${formatTimecodeMmSs(totalSecNum)} · ${totalWords} pal.${tailSummary}`;
    }
  }

  if (voiceContinuousPanelEl) {
    const showContinuous = ready && count > 0 && !shouldShowEditor;
    voiceContinuousPanelEl.hidden = !showContinuous;
    if (showContinuous && voiceContinuousListEl) {
      const selSceneNum = Number(state.selectedSceneByProject[proj.id] || 1);
      const activeMedia = getActiveMonitorMedia(getSelectedSceneDurationHint());
      const selMon = state.monitorSelectionByProject[proj.id];
      const isPlayingNow = Boolean(activeMedia.el && selMon?.key === 'scenes' && activeMedia.el.paused === false && !activeMedia.el.ended);
      const feedSig = `${proj.id}|${count}|${totalSecVal}|${totalWords}|${blueprintScenes.map((s) => `${s?.escena}:${s?.duracion_seg}:${(s?.copy || '').length}`).join(',')}`;
      if (feedSig !== lastVoiceContinuousSig || !voiceContinuousListEl.innerHTML) {
        lastVoiceContinuousSig = feedSig;
        voiceContinuousListEl.innerHTML = Array.from({ length: count }, (_, idx) => {
          const sc = blueprintScenes[idx] || {};
          const saved = hasStoryPartition ? null : savedScenes[idx];
          const b = saved?.calibratedBlock || {};
          const needsFlow = (sc.needsFlow ?? b.needsFlow) !== false;
          const num = Number(sc.escena || b.bloque || idx + 1);
          const padNum = String(num).padStart(2, '0');
          const off = offsets[idx] || { startSec: 0, endSec: Number(sc.duracion_seg || 0), dur: Number(sc.duracion_seg || 0) };
          const copy = String(sc.copy || b.copy_bloque || sc.copy_original || '').trim();
          const words = copy ? copy.split(/\s+/).filter(Boolean).length : 0;
          const dur = Number(sc.duracion_seg ?? b.duracion_seg ?? off.dur ?? 0);
          const rawFin = hasStoryPartition ? sc.tiempos_voz_seg?.fin_voz : (b.fin_voz_seg ?? sc.tiempos_voz_seg?.fin_voz);
          const finVozSec = rawFin !== undefined && rawFin !== null && Number.isFinite(Number(rawFin)) ? Number(rawFin) : null;
          const scRowTail = sc.tiempos_voz_seg?.pausa_final ?? sc.tiempos_voz_seg?.pausa_final_seg;
          const rawTail = needsFlow
            ? ((hasStoryPartition ? scRowTail : b.pausa_final_seg) ??
              scRowTail ??
              (finVozSec !== null && dur > 0 ? Math.max(0, dur - finVozSec) : null))
            : null;
          const tailSec = rawTail !== undefined && rawTail !== null && Number.isFinite(Number(rawTail)) ? Number(rawTail) : null;
          const tailOk = tailSec !== null && tailSec <= 0.5;
          const emotion = String(sc.emocion_principal || b.emocion_principal || 'normal').toLowerCase();
          const emotionLabel = emotionLabels[emotion] || emotion;
          const isAct = num === selSceneNum;
          const isPlayed = state.continuousVoiceMode && num < selSceneNum;
          const rangeText = `${formatTimecodeMmSs(off.startSec, { floor: true })}–${formatTimecodeMmSs(off.endSec)}`;
          const voiceMeta = finVozSec !== null
            ? `${formatCleanSec(dur)}s · Voz ${finVozSec.toFixed(2)}s · ${words} pal.`
            : `${formatCleanSec(dur)}s · ${words} pal.`;
          return `
            <article class="voice-script-row${isAct ? ' is-active' : ''}${isPlayed ? ' is-played' : ''}" data-voice-row="${num}">
              <div class="voice-row-left">
                <button type="button" class="voice-row-play-btn" data-voice-play-scene="${num}" aria-label="Escuchar desde Escena ${padNum}">
                  ${isAct && isPlayingNow ? '⏸' : '▶'}
                </button>
                <div class="voice-row-time-col">
                  <span class="voice-row-num">Escena ${padNum}</span>
                  <span class="voice-row-range">${rangeText}</span>
                </div>
              </div>
              <div class="voice-row-body">
                <p class="voice-row-copy">${escapeHtml(copy || 'Sin texto disponible.')}</p>
                <div class="voice-row-meta">
                  <span class="voice-row-stat">${escapeHtml(voiceMeta)}</span>
                  ${
                    !needsFlow
                      ? `<span class="bento-tail-pill" data-tail-state="ok">Modo: visual · Sin Flow</span>`
                      : tailSec !== null
                        ? `<span class="bento-tail-pill" data-tail-state="${tailOk ? 'ok' : 'warn'}">${tailOk ? `Cola ${tailSec.toFixed(2)}s ✓` : `Cola ${tailSec.toFixed(2)}s > 0.50s`}</span>`
                        : ''
                  }
                  <span class="bento-pill-tag">Tono: ${escapeHtml(emotionLabel)}</span>
                </div>
              </div>
              <span class="voice-row-progress" aria-hidden="true"></span>
            </article>
          `;
        }).join('');
      }
      syncVoiceContinuousLiveState(proj, {
        sceneNum: selSceneNum,
        localSec: isPlayingNow ? Number(activeMedia.el?.currentTime || 0) : 0,
        localDur: Number(activeMedia.el?.duration || offsets[selSceneNum - 1]?.dur || 0),
        totalSec: totalSecNum,
        isPlaying: isPlayingNow,
      });
    }
  }
  syncAdaptiveStageLayout(proj, state.activeSection);

  if (preparationResults) preparationResults.hidden = count === 0 && !calibration;
  if (preparationStatus) {
    preparationStatus.textContent =
      calibration?.status === 'stale'
        ? 'Guion modificado · nueva revisión pendiente'
        : `${readyCount}/${count} escenas ${legacy ? 'guardadas' : 'listas'}`;
  }
  if (preparationNote) {
    preparationNote.textContent = ready && proj.blueprint?.storyPartition?.presenterVersion === 1
      ? 'Voz original a 1×. Consulta en Ciro · Flow las frases elegidas y cuánto duran en pantalla.'
      : legacy
      ? 'Producción anterior conservada. Sus audios no se han recalibrado con el nuevo margen de 0,5 s.'
      : calibration?.status === 'stale'
        ? 'El guion o la voz cambiaron. Prepara una nueva revisión antes de crear los clips y documentos.'
        : ready
          ? `Bloques continuos de ${getProjectBlockRangeLabel(proj)} a 1.0x listos sin alterar el guion + reloj de palabras sellado para el Paso 2 (Dirección) y Paso 3 (Flow opcional).`
          : 'Se conservan las escenas válidas. El JSON de Flow se habilitará cuando todas cumplan; revisa los motivos de las pendientes.';
  }
  if (retryPendingScenesBtn) retryPendingScenesBtn.hidden = !calibration || calibration.status !== 'pending';
  if (flowDelivery) flowDelivery.hidden = !ready || !proj.jsonUrl;
  if (textosOpenProduccionBtn) textosOpenProduccionBtn.hidden = !ready;
  if (bpDlJson) {
    if (ready && proj.jsonUrl) {
      bpDlJson.href = proj.jsonUrl;
      bpDlJson.download = proj.jsonFileName || 'blueprint-flow.json';
    } else {
      bpDlJson.removeAttribute('href');
    }
  }
  updateJsonViewerContent(proj);
  if (!ready && jsonInspectorDrawer) jsonInspectorDrawer.hidden = true;
  renderSceneDetailCard(proj);
  if (!preparationScenes) return;

  const hasBookendBody =
    blueprintScenes.some((item) => item && item.needsFlow === false) ||
    savedScenes.some((item) => item?.calibratedBlock?.needsFlow === false) ||
    plannedScenes.some((item) => item && item.needsFlow === false);
  const selectedSceneNum = Number(state.selectedSceneByProject[proj.id] || 1);

  preparationScenes.innerHTML = Array.from({ length: count }, (_, index) => {
    const saved = hasStoryPartition ? null : savedScenes[index];
    const b = saved?.calibratedBlock || {};
    const sc = blueprintScenes[index] || {};
    const plan = hasStoryPartition ? {} : plannedScenes[index] || {};
    const needsFlow = (sc.needsFlow ?? b.needsFlow ?? plan.needsFlow) !== false;
    const num = Number(sc.escena || b.bloque || index + 1);
    const padNum = String(num).padStart(2, '0');
    const humanRole = buildHumanSceneTitle(sc, b, plan, index, count, hasBookendBody);
    const cardTitle = hasBookendBody ? humanRole : `${padNum} ${humanRole}`;
    const duration = Number(sc.duracion_seg ?? b.duracion_seg ?? plan.duracion_objetivo_seg ?? 0);
    const sceneReady = legacy || hasStoryPartition || saved?.status === 'ready';
    const sw = (proj.sceneWavs || []).find((item) => Number(item.escena) === num);
    const wavUrl = hasStoryPartition ? (sw?.url || '') : (saved?.url || sw?.url || '');
    const scPrepTail = sc.tiempos_voz_seg?.pausa_final ?? sc.tiempos_voz_seg?.pausa_final_seg;
    const scPrepFin = sc.tiempos_voz_seg?.fin_voz ?? b.fin_voz_seg;
    const rowTail =
      (hasStoryPartition ? scPrepTail : (b.pausa_final_seg ?? scPrepTail)) ??
      (needsFlow && scPrepFin !== undefined && scPrepFin !== null && Number.isFinite(Number(scPrepFin)) && duration > 0
        ? Math.max(0, duration - Number(scPrepFin))
        : null);
    const isRowSel = num === selectedSceneNum;
    const flowScenesArr = !proj.localDirty ? state.fabricaStatus[proj.id]?.flow?.scenes || [] : [];
    const hasFlow = Boolean(
      !proj.localDirty &&
        (getSelectedCurrentTake(proj, String(num))?.origVideoUrl ||
          flowScenesArr.some((f) => Number(f.scene) === num && (f.file || f.url))),
    );
    const hasSync = Boolean(!proj.localDirty && getSelectedCurrentTake(proj, String(num))?.syncedVideoUrl);

    return `<article class="preparation-scene${sceneReady ? ' is-ready' : ' is-pending'}${isRowSel ? ' is-selected-monitor' : ''}" data-scene-row="${num}">
      <div class="queue-item-main">
        <span class="queue-active-kicker">ACTIVE</span>
        <div class="queue-item-title-line">
          <strong class="queue-item-title">${escapeHtml(cardTitle)}</strong>
          <span class="queue-item-dur">· ${duration ? `${formatCleanSec(duration)}s` : '—'}</span>
          ${sceneReady && needsFlow && Number.isFinite(Number(rowTail)) && Number(rowTail) > 0.5 ? `<span class="queue-item-tail-warn" title="Silencio final mayor a 0.50s">· cola ${Number(rowTail).toFixed(2)}s</span>` : ''}
        </div>
        ${
          sceneReady && (hasFlow || hasSync)
            ? `<div class="queue-stage-dots" aria-hidden="true">
                <span class="q-stage-chip is-ok">Voz</span>
                ${hasFlow ? '<span class="q-stage-chip is-ok">Flow</span>' : ''}
                ${hasSync ? '<span class="q-stage-chip is-ok">1.0x</span>' : ''}
              </div>`
            : ''
        }
        ${!sceneReady && saved?.reason ? `<p class="scene-pending-reason">${escapeHtml(saved.reason)}</p>` : ''}
      </div>

      <div class="queue-item-right">
        ${isRowSel ? '<span class="queue-active-dot" aria-hidden="true"></span>' : ''}
        ${
          wavUrl && sceneReady
            ? `<button type="button" class="scene-action-icon" data-review-scene="${num}" data-review-url="${escapeHtml(wavUrl)}" aria-label="Escuchar escena ${num}">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4.5a1.5 1.5 0 0 1 2.28-1.28l12 7.5a1.5 1.5 0 0 1 0 2.56l-12 7.5A1.5 1.5 0 0 1 6 19.5v-15Z"/></svg>
                <span class="visually-hidden">Escuchar escena</span>
              </button>`
            : ''
        }
      </div>
    </article>`;
  }).join('');

  preparationScenes.querySelectorAll('[data-scene-row]').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target?.closest?.('button')) return;
      const num = Number(row.getAttribute('data-scene-row') || 1);
      const curSel = state.monitorSelectionByProject[proj.id];
      if (curSel && ['base', 'preview', 'final'].includes(curSel.key)) {
        const offsets = computeSceneStartOffsetsSec(proj);
        const found = offsets.find((o) => o.sceneNum === num);
        if (found) {
          state.selectedSceneByProject[proj.id] = num;
          seekFullMonitorToSec(proj, found.startSec, false);
          return;
        }
      }
      const take = getSelectedCurrentTake(proj, String(num));
      selectMonitorScene(num, take?.syncedVideoUrl ? 'sync' : 'wav', false);
    });
  });

  preparationScenes.querySelectorAll('[data-review-scene]').forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.stopPropagation?.();
      const num = Number(btn.dataset.reviewScene);
      const take = getSelectedCurrentTake(proj, String(num));
      selectMonitorScene(num, take?.syncedVideoUrl ? 'sync' : 'wav', true);
    }),
  );
}

function projectChatInstruction(proj) {
  if (!proj?.id) return '';
  const pipeline = state.fabricaStatus[proj.id];
  // A blank Studio project also reports delivery=publication. It has no saved workflow yet.
  if (proj.workflowKey || pipeline?.progress || pipeline?.delivery === 'creative' ||
      pipeline?.project?.episodeId || pipeline?.research?.present) {
    return 'npm run fabrica -- workflow resume --project ' + proj.id;
  }
  const mins = Number(proj.targetMinutes);
  const duration = mins > 0 ? ` de ${mins} ${mins === 1 ? 'minuto' : 'minutos'}` : '';
  return [
    proj.scriptText?.trim()
      ? `Crea el video con el guion literal guardado en el proyecto ${proj.id}.`
      : `Crea un video${duration} para el proyecto ${proj.id}.`,
    proj.name,
    proj.description,
    proj.sourceUrl && `Fuente de referencia — ${proj.sourceUrl}`,
  ].filter(Boolean).join('\n');
}

function renderDocumentsSection(proj) {
  const current=proj&&!proj.localDirty ? state.fabricaStatus[proj.id] || {} : {};
  const episode=current.episodeOverview;
  const command=projectChatInstruction(proj);
  if(storyChatRequest)storyChatRequest.textContent=command;
  if(documentsChatRequest)documentsChatRequest.textContent=command;
  if(storyStageStatus)storyStageStatus.textContent=episode?.animaticUrl ? 'Animático aprobado · '+episode.style+' · '+(episode.animaticReading||'') : episode?.opening
    ? 'Apertura '+episode.opening+' · '+episode.style : episode?.hasTimeline ? 'Montaje de '+episode.style+' listo para revisión.' : 'El director puede crear el montaje directamente o ensayar con la voz y el sonido.';
  if(storyBeatsPreview){
    storyBeatsPreview.hidden=!episode?.direction;
    storyBeatsPreview.textContent=episode?.direction || '';

  }
  if(documentsStatus)documentsStatus.textContent=episode?.sequences?.length
    ? episode.sequences.length+' secuencias · '+episode.tracks+' pistas de audio adicionales'
    : episode?.hasTimeline ? 'Composición continua · '+episode.tracks+' pistas de audio adicionales' : 'La producción continúa desde el chat.';
  if(documentsList)documentsList.innerHTML=(episode?.sequences || []).map(part=>
    '<p><strong>'+Number(part.startMs/1000).toFixed(1)+' s</strong> · '+escapeHtml(part.action ? [part.cause,part.action,part.result,part.sound].filter(Boolean).join(' · ') : part.intent || 'Secuencia')+'</p>').join('');
}
refreshDocumentsBtn?.addEventListener('click',()=>refreshFabricaStatus(true));

function fileToRawBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const commaIdx = res.indexOf(',');
      resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// ============================================================================
// 1. PANTALLA PRINCIPAL DE PROYECTOS — STUDIO COMMAND DECK + PULSO EDITORIAL
// ============================================================================
function deriveHomeProjectProgress(proj) {
  const st = proj?.stats || {};
  const topics = Array.isArray(state.editorialCatalog?.existingTopics) ? state.editorialCatalog.existingTopics : [];
  const topic = topics.find((t) => t && t.projectId === proj?.id) || null;
  const cachedStatus = state.fabricaStatus[proj?.id] || null;

  const hasScript = Boolean(String(proj?.scriptText || '').trim());
  const hasStage0 = Boolean(topic || cachedStatus?.research?.present);
  const voiceReady = Boolean(proj?.masterWavFileName && Number(st.sceneCount || 0) > 0);
  const flowCount = Number(st.syncedSceneCount || 0);
  const sceneCount = Number(st.sceneCount || 0);
  const flowTargetCount = Number.isFinite(Number(st.flowSceneCount))
    ? Number(st.flowSceneCount)
    : Array.isArray(proj?.blueprint?.escenas) && proj.blueprint.escenas.length
      ? proj.blueprint.escenas.filter((s) => s && s.needsFlow !== false).length
      : sceneCount;
  const montageDone = Boolean(st.hasFinalVideo || proj?.sessionMeta?.finalVideo?.fileName);
  const directionDone = cachedStatus?.stages?.some(s=>s.id==='production'&&s.status==='ready');
  const cut = studioCut(cachedStatus);
  const renderDone = cachedStatus ? Boolean(cut) : topic?.status === 'delivered';
  const storyDone = Boolean(
    cachedStatus?.stages?.find((s) => s.id === 'direction')?.status === 'ready' ||
      (voiceReady && (flowCount > 0 || montageDone || directionDone || renderDone)),
  );
  const flowDone =
    cachedStatus?.stages?.find((s) => s.id === 'flow')?.status === 'ready' ||
    (flowTargetCount > 0 ? flowCount >= flowTargetCount : Boolean(voiceReady && storyDone && sceneCount > 0));

  const presenterResolved = cachedStatus?.episodeOverview?.presenter === false || presenterProgress(cachedStatus?.episodeOverview).finished;
  const stepsDone = [hasStage0 || hasScript, voiceReady, storyDone, presenterResolved || flowDone, presenterResolved || montageDone, directionDone, renderDone];
  let currentIdx = stepsDone.findIndex((done) => !done);
  if (currentIdx < 0) currentIdx = 7;

  const stageNames = ['0. Investigación', '1. Voz', '2. Dirección', '3. Flow', '4. Montaje', '5. Producción', '6. Render'];
  let badgeClass = 'is-draft';
  let statusText = 'Borrador';
  let nextText = hasScript ? 'Siguiente: 1. Voz' : 'Iniciar Etapa 0 o 1. Voz';
  let bucket = 'draft';
  let thumbTone = hasScript ? 'script' : 'draft';

  if (renderDone) {
    badgeClass = 'is-done';
    statusText = cut?.statusText || 'Finalizado';
    nextText = cut?.key === 'preview' ? 'MP4 · Modo creativo' : '✓ Video 9:16 entregado';
    bucket = 'done';
    thumbTone = 'done';
  } else if (directionDone) {
    badgeClass = 'is-active';
    statusText = cachedStatus.delivery === 'creative' ? 'Montaje creativo' : 'En QA / Render';
    nextText = 'Siguiente: 6. Render';
    bucket = 'active';
    thumbTone = 'done';
  } else if (montageDone) {
    badgeClass = 'is-active';
    statusText = 'Montaje listo';
    nextText = 'Siguiente: 5. Producción';
    bucket = 'active';
    thumbTone = 'audio';
  } else if (flowCount > 0) {
    badgeClass = 'is-active';
    statusText = `Flow ${flowCount}/${flowTargetCount}`;
    nextText = flowDone ? 'Siguiente: 4. Montaje' : `Clips Flow (${flowCount}/${flowTargetCount})`;
    bucket = 'active';
    thumbTone = 'audio';
  } else if (voiceReady) {
    badgeClass = 'is-active';
    statusText = 'Voz 1.0x lista';
    nextText = storyDone ? 'Siguiente: 3. Flow' : 'Siguiente: 2. Dirección';
    bucket = 'active';
    thumbTone = 'audio';
  } else if (hasStage0 || hasScript) {
    badgeClass = 'is-active';
    statusText = hasStage0 ? 'Guion Etapa 0' : 'Guion listo';
    nextText = 'Siguiente: 1. Voz';
    bucket = 'active';
    thumbTone = 'script';
  }

  const estSec =
    Number(st.durationSec || 0) > 0
      ? Number(st.durationSec)
      : Number(st.wordCount || 0) > 0
        ? Math.round(Number(st.wordCount) / 3)
        : 0;

  return {
    stepsDone,
    currentIdx,
    stageNames,
    badgeClass,
    statusText,
    nextText,
    bucket,
    thumbTone,
    pillar: topic?.pillar || cachedStatus?.research?.pillar || null,
    thesis: topic?.thesis || cachedStatus?.research?.thesis || '',
    estSec,
  };
}

function setHomeStatusFilter(nextFilter = 'all', { focusTab = false } = {}) {
  const valid = ['all', 'active', 'done', 'draft'];
  const target = valid.includes(nextFilter) ? nextFilter : 'all';
  state.homeStatusFilter = target;
  if (homeStatusTablist) {
    for (const tab of homeStatusTablist.querySelectorAll('[data-home-filter]')) {
      const isSel = tab.getAttribute('data-home-filter') === target;
      tab.setAttribute('aria-selected', isSel ? 'true' : 'false');
      tab.setAttribute('tabindex', isSel ? '0' : '-1');
      tab.toggleAttribute?.('focusgroupstart', isSel);
      if (isSel && focusTab) tab.focus?.();
    }
  }
  renderProjectsHome();
}

homeStatusTablist?.addEventListener?.('click', (event) => {
  const tab = event.target?.closest?.('[data-home-filter]');
  if (tab) setHomeStatusFilter(tab.getAttribute('data-home-filter'));
});

homeStatusTablist?.addEventListener?.('keydown', (event) => {
  const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const order = ['all', 'active', 'done', 'draft'];
  const cur = Math.max(0, order.indexOf(state.homeStatusFilter));
  let next = cur;
  if (event.key === 'ArrowRight') next = (cur + 1) % order.length;
  else if (event.key === 'ArrowLeft') next = (cur - 1 + order.length) % order.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = order.length - 1;
  event.preventDefault();
  setHomeStatusFilter(order[next], { focusTab: true });
});

function getFilteredAndSortedProjects() {
  const q = state.searchQuery.trim().toLowerCase();
  const filterBucket = state.homeStatusFilter || 'all';
  let list = [...state.projects];

  if (filterBucket !== 'all') {
    list = list.filter((p) => deriveHomeProjectProgress(p).bucket === filterBucket);
  }

  if (q) {
    list = list.filter((p) => {
      const prog = deriveHomeProjectProgress(p);
      const haystack = `${p.name || ''} ${p.description || ''} ${p.scriptText || ''} ${p.statusLabel || ''} ${prog.pillar || ''} ${prog.statusText}`.toLowerCase();
      return haystack.includes(q);
    });
  }

  const statusRank = {
    final_ready: 5,
    scenes_syncing: 4,
    voice_ready: 3,
    draft: 2,
    empty: 1,
  };

  list.sort((a, b) => {
    if (state.sortBy === 'oldest') return (a.updatedAt || '') > (b.updatedAt || '') ? 1 : -1;
    if (state.sortBy === 'name_asc') return String(a.name || '').localeCompare(String(b.name || ''), 'es');
    if (state.sortBy === 'name_desc') return String(b.name || '').localeCompare(String(a.name || ''), 'es');
    if (state.sortBy === 'status') {
      const diff = (statusRank[b.statusKey] || 0) - (statusRank[a.statusKey] || 0);
      if (diff !== 0) return diff;
    }
    return (a.updatedAt || '') < (b.updatedAt || '') ? 1 : -1;
  });

  return list;
}

function renderProjectsHome() {
  if (!projectsGrid) return;
  const totalCount = state.projects.length;
  const counts = { all: totalCount, active: 0, done: 0, draft: 0 };
  let totalEstSec = 0;
  for (const p of state.projects) {
    const info = deriveHomeProjectProgress(p);
    counts[info.bucket] = (counts[info.bucket] || 0) + 1;
    totalEstSec += info.estSec || 0;
  }

  if (projectsCountBadge) {
    projectsCountBadge.textContent = `${totalCount} ${totalCount === 1 ? 'proyecto' : 'proyectos'}`;
  }
  if (homeCountAll) homeCountAll.textContent = String(counts.all);
  if (homeCountActive) homeCountActive.textContent = String(counts.active);
  if (homeCountDone) homeCountDone.textContent = String(counts.done);
  if (homeCountDraft) homeCountDraft.textContent = String(counts.draft);
  if (homeSummaryInline) {
    homeSummaryInline.textContent = totalCount > 0
      ? `${counts.active} en curso · ${counts.done} finalizados${totalEstSec > 0 ? ` · ~${formatEstMinutesSec(totalEstSec)} en producción` : ''}`
      : 'Estudio listo para una nueva producción';
  }

  const list = getFilteredAndSortedProjects();

  if (totalCount === 0) {
    if (homeDeckColumns) homeDeckColumns.hidden = true;
    projectsEmptyState.hidden = false;
    projectsEmptyTitle.textContent = 'Sin producciones activas';
    projectsEmptyDesc.textContent = 'Crea tu primera producción o elige una idea del Radar editorial.';
    btnNewProjectEmpty.hidden = false;
    projectsGrid.innerHTML = '';
    return;
  }

  if (list.length === 0) {
    if (homeDeckColumns) homeDeckColumns.hidden = true;
    projectsEmptyState.hidden = false;
    projectsEmptyTitle.textContent = state.searchQuery
      ? 'Sin resultados para tu búsqueda'
      : `No hay producciones en «${state.homeStatusFilter === 'done' ? 'Finalizados' : state.homeStatusFilter === 'draft' ? 'Borradores' : 'En curso'}»`;
    projectsEmptyDesc.textContent = state.searchQuery
      ? `No hay producciones que coincidan con «${state.searchQuery}».`
      : 'Cambia de filtro arriba o crea una nueva producción.';
    btnNewProjectEmpty.hidden = true;
    projectsGrid.innerHTML = '';
    return;
  }

  projectsEmptyState.hidden = true;
  if (homeDeckColumns) homeDeckColumns.hidden = false;

  projectsGrid.innerHTML = list
    .map((proj) => {
      const st = proj.stats || {};
      const prog = deriveHomeProjectProgress(proj);
      const excerpt = proj.scriptText
        ? proj.scriptText.slice(0, 128)
        : prog.thesis || proj.description || 'Sin guion redactado todavía.';

      const durBadge = prog.estSec > 0 ? formatEstMinutesSec(prog.estSec) : '9:16';
      let thumbInnerHtml = '';
      const videoUrl = studioCut(state.fabricaStatus[proj.id])?.url || st.previewVideoUrl;
      if (videoUrl) {
        thumbInnerHtml = `
          <video data-preview-src="${escapeHtml(videoUrl)}" muted loop playsinline preload="none"></video>
          <span class="slate-mini-badge">${escapeHtml(durBadge)}</span>
        `;
      } else if (st.sceneCount > 0) {
        thumbInnerHtml = `
          <div class="project-thumb-wave" aria-hidden="true">
            <span></span><span></span><span></span><span></span><span></span>
          </div>
          <span class="slate-mini-badge">${escapeHtml(durBadge)}</span>
        `;
      } else {
        thumbInnerHtml = `
          <div class="slate-mini-lines" aria-hidden="true"><i></i><i></i><i></i></div>
          <span class="slate-mini-badge">${escapeHtml(durBadge)}</span>
        `;
      }

      const stageTrackHtml = prog.stepsDone
        .map((isDone, idx) => {
          const cls = isDone ? 'is-done' : idx === prog.currentIdx ? 'is-current' : '';
          return `<span class="slate-stage-seg ${cls}" title="${escapeHtml(prog.stageNames[idx])}"></span>`;
        })
        .join('');

      const primaryMetric = prog.estSec > 0 ? `~${formatEstMinutesSec(prog.estSec)}` : 'Sin tiempo';
      const secondaryMetric =
        st.sceneCount > 0
          ? `${st.sceneCount} esc · ${st.syncedSceneCount || 0}/${st.sceneCount} clips`
          : `${st.wordCount || 0} palabras`;

      return `
        <article class="project-card project-slate-row" role="listitem" data-project-card="${escapeHtml(proj.id)}" data-open-project="${escapeHtml(proj.id)}">
          <div class="slate-identity">
            <div class="project-card-thumb slate-thumb-916" data-thumb-tone="${escapeHtml(prog.thumbTone)}" data-open-project="${escapeHtml(proj.id)}">
              ${thumbInnerHtml}
            </div>

            <div class="slate-title-block">
              <div class="slate-title-line">
                <button type="button" class="project-card-title-btn" data-open-project="${escapeHtml(proj.id)}">
                  ${escapeHtml(proj.name)}
                </button>
                <span class="slate-status-inline ${escapeHtml(prog.badgeClass)}">
                  <i class="slate-status-dot" aria-hidden="true"></i>
                  <span>${escapeHtml(prog.statusText)}</span>
                </span>
                ${prog.pillar ? `<span class="slate-pillar-tag">${escapeHtml(prog.pillar)}</span>` : ''}
                <span class="project-card-updated">${escapeHtml(formatRelativeDate(proj.updatedAt))}</span>
              </div>
              <p class="slate-excerpt">${escapeHtml(excerpt)}</p>
            </div>
          </div>

          <div class="slate-progress-col" aria-label="Avance por etapas: ${escapeHtml(prog.nextText)}">
            <div class="slate-stage-track" aria-hidden="true">${stageTrackHtml}</div>
            <span class="slate-stage-caption"><strong>${escapeHtml(prog.nextText)}</strong></span>
          </div>

          <div class="slate-metrics-col">
            <span>${escapeHtml(primaryMetric)}</span>
            <span class="slate-metrics-sub">${escapeHtml(secondaryMetric)}</span>
          </div>

          <div class="project-card-actions slate-actions-col">
            <button type="button" class="btn btn-factory-card btn-xs" data-open-factory="${escapeHtml(proj.id)}" title="Abrir en lienzo isométrico de la fábrica">
              Fábrica 2.5D
            </button>
            <button type="button" class="btn btn-primary btn-xs" data-open-project="${escapeHtml(proj.id)}">
              Abrir →
            </button>
            <button
              type="button"
              class="btn-icon slate-quiet-icon"
              data-rename-project="${escapeHtml(proj.id)}"
              data-project-name="${escapeHtml(proj.name)}"
              aria-label="Renombrar proyecto"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
            </button>
            <button
              type="button"
              class="btn-icon btn-icon-danger slate-quiet-icon"
              data-delete-project="${escapeHtml(proj.id)}"
              data-project-name="${escapeHtml(proj.name)}"
              aria-label="Eliminar proyecto"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
            </button>
          </div>
        </article>
      `;
    })
    .join('');

  projectsGrid.querySelectorAll('.project-slate-row').forEach((row) => {
    const vid = row.querySelector('video');
    if (vid) {
      row.addEventListener('mouseenter', () => {
        if (!vid.getAttribute('src') && vid.dataset.previewSrc) {
          vid.src = vid.dataset.previewSrc;
        }
        vid.play().catch(() => {});
      });
      row.addEventListener('mouseleave', () => {
        vid.pause();
        vid.currentTime = 0;
      });
    }
    row.addEventListener('click', (e) => {
      if (e.target?.closest?.('button, a')) return;
      const pid = row.getAttribute('data-open-project');
      if (pid) openProjectWorkspace(pid);
    });
  });

  projectsGrid.querySelectorAll('button[data-open-project], .project-card-thumb[data-open-project]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const pid = el.getAttribute('data-open-project');
      if (pid) openProjectWorkspace(pid);
    });
  });

  projectsGrid.querySelectorAll('[data-open-factory]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const pid = el.getAttribute('data-open-factory');
      if (pid) openProjectWorkspace(pid, null, 'factory');
    });
  });

  projectsGrid.querySelectorAll('[data-rename-project]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openProjectModalForRename(btn.getAttribute('data-rename-project'), btn.getAttribute('data-project-name') || '');
    });
  });

  projectsGrid.querySelectorAll('[data-delete-project]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const pid = btn.getAttribute('data-delete-project');
      const curName = btn.getAttribute('data-project-name') || 'este proyecto';
      const targetProj = state.projects.find((p) => p.id === pid);
      const st = targetProj?.stats || {};
      openConfirmDeleteDialog({
        title: `Eliminar proyecto «${curName}»`,
        message: `¿Confirmas que deseas eliminar el proyecto «${curName}»?`,
        scope: `Se borrarán permanentemente su guion (${st.wordCount || 0} palabras), ${st.sceneCount || 0} audios WAV por escena y ${st.totalTakesCount || 0} tomas sincronizadas.`,
        onConfirm: () => deleteProjectById(pid),
      });
    });
  });
}

function renderHomeEditorialPulse() {
  const catalog = state.editorialCatalog;
  if (homePillarsEqualizer && catalog?.pillarRotation?.rankedPillars) {
    const pillars = catalog.pillarRotation.rankedPillars;
    const nextId = catalog.pillarRotation.recommendedPillar?.id || null;
    const maxCount = Math.max(1, ...pillars.map((p) => Number(p.totalVideos || 0)));
    const totalVideos = pillars.reduce((acc, p) => acc + Number(p.totalVideos || 0), 0);
    if (homeNextPillarNote) {
      homeNextPillarNote.textContent = `${totalVideos} ${totalVideos === 1 ? 'video' : 'videos'} · rotación activa`;
    }
    homePillarsEqualizer.innerHTML = pillars
      .map((p) => {
        const count = Number(p.totalVideos || 0);
        const pct = count > 0 ? Math.max(12, Math.round((count / maxCount) * 100)) : 6;
        const isNext = p.id === nextId;
        return `
          <div class="home-pillar-row${isNext ? ' is-next' : ''}" title="${escapeHtml(p.description || '')}">
            <div class="home-pillar-label-wrap">
              <span class="home-pillar-name">${escapeHtml(p.name)}</span>
              ${isNext ? '<span class="home-pillar-next-tag">Siguiente</span>' : ''}
            </div>
            <div class="home-pillar-track" aria-hidden="true"><span class="home-pillar-fill" style="inline-size:${pct}%"></span></div>
            <span class="home-pillar-count">${count}</span>
          </div>
        `;
      })
      .join('');
  }

  const radar = state.editorialRadar;
  const totalRadarCount = Number(radar?.opportunitiesCount || radar?.opportunities?.length || 0);
  if (editorialTabRadarCount && totalRadarCount > 0) {
    editorialTabRadarCount.textContent = String(totalRadarCount);
  }
  if (editorialTabRegistryCount && Array.isArray(catalog?.existingTopics)) {
    editorialTabRegistryCount.textContent = String(catalog.existingTopics.length);
  }

  if (homeRadarOpportunities) {
    const opps = Array.isArray(radar?.opportunities) ? radar.opportunities.slice(0, 4) : [];
    const totalCount = totalRadarCount || opps.length;
    if (homeRadarStatusNote) {
      homeRadarStatusNote.textContent = radar?.generatedAt
        ? `${totalCount} señales · ${radar.fromCache ? 'caché' : 'fresco'}`
        : 'EN + ZH · costo $0';
    }
    if (!opps.length) {
      homeRadarOpportunities.innerHTML = `
        <div class="home-radar-empty-row">
          <span class="meta-text">Sin señales escaneadas todavía. Abre el Radar para explorar y escanear fuentes EN/ZH sin costo.</span>
          <button type="button" class="btn btn-secondary btn-xs" id="home-radar-empty-open-btn">Abrir Radar →</button>
        </div>
      `;
      document.getElementById('home-radar-empty-open-btn')?.addEventListener?.('click', () => {
        openEditorialRegistryDialog({ tab: 'radar' });
      });
    } else {
      homeRadarOpportunities.innerHTML = opps
        .map((it) => {
          const lang = String(it.lang || 'en').toLowerCase();
          const mult = it.outlierRatio ? `×${Number(it.outlierRatio).toFixed(1)}` : it.points ? `${it.points} pts` : it.stars ? `★${it.stars}` : '';
          const gapOk = it.spanishSaturation?.verdict === 'high_opportunity' || it.spanishGap === 'high_opportunity';
          const shortTitle = String(it.title || 'Idea del radar').trim();
          return `
            <div class="home-radar-row">
              <span class="home-radar-lang${lang === 'zh' ? ' is-zh' : ''}">${escapeHtml(lang)}</span>
              <div class="home-radar-main">
                <a class="home-radar-title" href="${escapeHtml(it.url || '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(shortTitle)}</a>
                <div class="home-radar-sub">
                  ${it.channelName ? `<span>${escapeHtml(it.channelName)}</span>` : ''}
                  ${mult ? `<span>· ${escapeHtml(mult)}</span>` : ''}
                  ${gapOk ? '<span class="home-radar-gap-ok">· Brecha ES alta</span>' : ''}
                </div>
              </div>
              <button
                type="button"
                class="btn btn-ghost btn-xs"
                data-launch-radar-title="${escapeHtml(shortTitle)}"
                data-launch-radar-url="${escapeHtml(it.url || '')}"
                data-launch-radar-channel="${escapeHtml(it.channelName || '')}"
              >+ Crear</button>
            </div>
          `;
        })
        .join('');

      homeRadarOpportunities.querySelectorAll('[data-launch-radar-title]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const suggested = btn.getAttribute('data-launch-radar-title') || '';
          const sourceUrl = btn.getAttribute('data-launch-radar-url') || '';
          const channelName = btn.getAttribute('data-launch-radar-channel') || '';
          openProjectModalForCreate(suggested.slice(0, 72), { sourceUrl, channelName });
        });
      });
    }
  }
}

let homePulseInFlight = false;
async function loadHomeEditorialPulse({ refreshRadar = false } = {}) {
  if (homePulseInFlight && !refreshRadar) return;
  homePulseInFlight = true;
  try {
    const catRes = await fetch('/api/fabrica/editorial');
    if (catRes?.ok) {
      const cat = await catRes.json();
      if (cat?.pillarRotation) {
        state.editorialCatalog = cat;
        renderProjectsHome();
        renderHomeEditorialPulse();
      }
    }
    const radarUrl = refreshRadar ? '/api/fabrica/editorial/radar?refresh=1&limit=80' : '/api/fabrica/editorial/radar?limit=80';
    const radRes = await fetch(radarUrl);
    if (radRes?.ok) {
      const rad = await radRes.json();
      if (rad && Array.isArray(rad.opportunities)) {
        state.editorialRadar = rad;
        renderHomeEditorialPulse();
      }
    }
    if (!state.visualSystemCatalog) {
      loadVisualSystemCatalog({ force: false }).catch(() => {});
    }
  } catch {
    renderHomeEditorialPulse();
  } finally {
    homePulseInFlight = false;
  }
}

homeRadarOpenAllBtn?.addEventListener?.('click', () => openEditorialRegistryDialog({ tab: 'radar' }));
homePulseOpenRegistryBtn?.addEventListener?.('click', () => openEditorialRegistryDialog({ tab: 'registry' }));

projectsSearchInput?.addEventListener('input', () => {
  state.searchQuery = projectsSearchInput.value || '';
  renderProjectsHome();
});

projectsSortSelect?.addEventListener('change', () => {
  state.sortBy = projectsSortSelect.value || 'recent';
  renderProjectsHome();
});

// ============================================================================
// CREAR, RENOMBRAR Y ELIMINAR PROYECTOS
// ============================================================================
function syncProjectModalDuration(rawMinutes = 3) {
  const num = Number(rawMinutes);
  const mins = Number.isFinite(num) && num >= 0.2
    ? (num < 1 ? Number(Math.max(0.2, num).toFixed(2)) : Math.max(1, Math.min(20, Math.round(num))))
    : 3;
  if (projectModalMinutes) projectModalMinutes.value = String(mins);
  const radios = projectModalDurationPresets?.querySelectorAll?.('input[name="project-target-minutes"]') || [];
  radios.forEach((r) => {
    r.checked = Number(r.value) === mins;
  });
  if (projectModalDurationHint) {
    const words = Math.round(mins * 180);
    projectModalDurationHint.textContent = `~${words.toLocaleString('es-PE')} palabras · 1.0x (9:16)`;
  }
  return mins;
}

projectModalDurationPresets?.addEventListener?.('change', (event) => {
  const input = event.target?.closest?.('input[name="project-target-minutes"]');
  if (input) syncProjectModalDuration(input.value);
});
projectModalMinutes?.addEventListener?.('input', () => {
  if (projectModalMinutes.value !== '') {
    syncProjectModalDuration(projectModalMinutes.value);
  }
});

function openProjectModalForCreate(prefillName = '', opts = {}) {
  if (!projectModalDialog) return;
  const safeName = typeof prefillName === 'string' ? prefillName : '';
  const sourceUrl = typeof opts?.sourceUrl === 'string' ? opts.sourceUrl.trim() : '';
  const channelName = typeof opts?.channelName === 'string' ? opts.channelName.trim() : '';
  const targetMinutes = Number(opts?.targetMinutes) || 3;

  projectModalId.value = '';
  if (projectModalSourceUrl) projectModalSourceUrl.value = sourceUrl;
  if (projectModalSourcePreview) {
    if (sourceUrl) {
      projectModalSourcePreview.hidden = false;
      projectModalSourcePreview.innerHTML = `
        <span>Referencia: ${escapeHtml(channelName || 'Radar $0')}</span>
        <a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">Ver fuente ↗</a>
      `;
    } else {
      projectModalSourcePreview.hidden = true;
      projectModalSourcePreview.innerHTML = '';
    }
  }
  projectModalTitle.textContent = sourceUrl ? 'Crear video desde Radar' : 'Nuevo proyecto de producción';
  if (submitProjectModalBtn) submitProjectModalBtn.textContent = 'Crear proyecto';
  projectModalName.value = safeName;
  projectModalDesc.value = typeof opts?.description === 'string' ? opts.description.trim() : '';
  syncProjectModalDuration(targetMinutes);
  if (projectModalDescField) projectModalDescField.hidden = false;
  projectModalDialog.showModal();
  setTimeout(() => projectModalName.focus(), 40);
}

function openProjectModalForRename(projectId, currentName = '') {
  if (!projectModalDialog) return;
  const proj = state.projects.find((p) => p.id === projectId);
  projectModalId.value = projectId;
  if (projectModalSourceUrl) projectModalSourceUrl.value = proj?.sourceUrl || '';
  if (projectModalSourcePreview) {
    projectModalSourcePreview.hidden = true;
    projectModalSourcePreview.innerHTML = '';
  }
  projectModalTitle.textContent = 'Editar proyecto';
  if (submitProjectModalBtn) submitProjectModalBtn.textContent = 'Guardar cambios';
  projectModalName.value = currentName || proj?.name || '';
  projectModalDesc.value = proj?.description || '';
  syncProjectModalDuration(proj?.targetMinutes || 3);
  if (projectModalDescField) projectModalDescField.hidden = false;
  projectModalDialog.showModal();
  setTimeout(() => {
    projectModalName.focus();
    projectModalName.select();
  }, 40);
}

btnNewProjectTop?.addEventListener('click', () => openProjectModalForCreate());
btnNewProjectEmpty?.addEventListener('click', () => openProjectModalForCreate());
wsRenameProjectBtn?.addEventListener('click', () => {
  const proj = getActiveProject();
  if (proj) openProjectModalForRename(proj.id, proj.name);
});

closeProjectModalBtn?.addEventListener('click', () => projectModalDialog?.close());
cancelProjectModalBtn?.addEventListener('click', () => projectModalDialog?.close());

projectModalForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const existingId = projectModalId.value.trim();
  const name = projectModalName.value.trim();
  const description = projectModalDesc.value.trim();
  const targetMinutes = syncProjectModalDuration(projectModalMinutes?.value || 3);
  const sourceUrl = projectModalSourceUrl?.value?.trim?.() || '';
  if (!name) return;

  try {
    if (existingId) {
      const res = await fetch('/api/projects/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: existingId, name, description, targetMinutes }),
      });
      const data = await res.json();
      if (res.ok && Array.isArray(data.projects)) {
        state.projects = data.projects;
        renderProjectsHome();
        if (state.activeProjectId === existingId) {
          renderActiveWorkspace();
        }
      }
    } else {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          description,
          targetMinutes,
          ...(sourceUrl ? { sourceUrl } : {}),
          voiceId: activeVoiceSelect?.value || 'voice_vlep7gug981e',
        }),
      });
      const data = await res.json();
      if (res.ok && data.project) {
        state.projects = Array.isArray(data.projects) ? data.projects : [data.project, ...state.projects];
        projectModalDialog?.close();
        openProjectWorkspace(data.project.id, 'investigacion');
        return;
      }
    }
  } catch {
    // ignore modal error
  }
  projectModalDialog?.close();
});

function openConfirmDeleteDialog({ title, message, scope, confirmLabel = 'Sí, eliminar definitivamente', onConfirm }) {
  if (!confirmDeleteDialog) return;
  confirmDeleteTitle.textContent = title || 'Confirmar eliminación';
  confirmDeleteMessage.textContent = message || '¿Deseas eliminar este elemento?';
  confirmDeleteScope.textContent = scope || 'Esta acción no se puede deshacer.';
  acceptConfirmDeleteBtn.textContent = confirmLabel;
  state.pendingDeleteAction = onConfirm;
  confirmDeleteDialog.showModal();
  cancelConfirmDeleteBtn.focus?.();
}

confirmDeleteDialog?.addEventListener('close', () => { state.pendingDeleteAction = null; });
closeConfirmDeleteBtn?.addEventListener('click', () => confirmDeleteDialog?.close());
cancelConfirmDeleteBtn?.addEventListener('click', () => confirmDeleteDialog?.close());

acceptConfirmDeleteBtn?.addEventListener('click', async () => {
  const fn = state.pendingDeleteAction;
  state.pendingDeleteAction = null;
  confirmDeleteDialog?.close();
  if (typeof fn === 'function') await fn();
});

async function deleteProjectById(projectId) {
  try {
    const res = await fetch('/api/projects/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId }),
    });
    const data = await res.json();
    if (res.ok && Array.isArray(data.projects)) {
      state.projects = data.projects;
      if (state.activeProjectId === projectId) {
        state.activeProjectId = null;
        showProjectsHomeScreen();
      } else {
        renderProjectsHome();
        populateQuickProjectSwitcher();
      }
    }
  } catch {
    // ignore error
  }
}

// ============================================================================
// NAVEGACIÓN Y POLLING UNIFICADO LIGERO DE SOLO LECTURA
// ============================================================================
async function flushPendingProjectSave() {
  if (state.saveDebounceTimer) {
    clearTimeout(state.saveDebounceTimer);
    state.saveDebounceTimer = null;
  }
  const pid = state.dirtyScriptProjectId;
  if (!pid) return;
  state.dirtyScriptProjectId = null;
  const proj = state.projects.find((p) => p.id === pid);
  if (!proj) return;
  try {
    const res = await fetch('/api/projects/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: pid,
        scriptText: proj.scriptText || '',
        voiceId: proj.voiceId || activeVoiceSelect?.value || 'voice_vlep7gug981e',
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'No se pudo guardar el proyecto.');
    if (Array.isArray(data.projects)) state.projects = data.projects;
    if (state.activeProjectId === pid) {
      renderUnifiedProductionSection(getActiveProject());
      updateTopbarAndFlowStepper();
    }
    return true;
  } catch (err) {
    state.dirtyScriptProjectId = pid;
    if (wsSaveStatus) wsSaveStatus.textContent = 'Error al guardar';
    showToast(ttsFeedback, err.message || 'No se pudo guardar el proyecto.', 'error');
    return false;
  }
}

function computeWorkspacePollDelayMs(projectId) {
  const current = state.fabricaStatus[projectId] || {};
  const busy =
    Boolean(current.telemetry?.activeOp) ||
    current.render?.status === 'running';
  if (state.workspaceViewMode === 'factory') {
    return busy ? 1200 : 2000;
  }
  return busy ? 2000 : 4000;
}

function stopWorkspacePolling() {
  if (state.workspacePollTimer) {
    clearTimeout(state.workspacePollTimer);
    state.workspacePollTimer = null;
  }
  ensureLiveClockTicker(false);
}

function scheduleWorkspacePolling() {
  if (state.workspacePollTimer) {
    clearTimeout(state.workspacePollTimer);
    state.workspacePollTimer = null;
  }
  if (!state.activeProjectId || projectWorkspaceView?.hidden) return;
  if (document.visibilityState === 'hidden') return;

  const delayMs = computeWorkspacePollDelayMs(state.activeProjectId);
  state.workspacePollTimer = setTimeout(async () => {
    state.workspacePollTimer = null;
    if (!state.activeProjectId || document.visibilityState === 'hidden') return;
    await refreshFabricaStatus(false);
    scheduleWorkspacePolling();
  }, delayMs);
}

document.addEventListener?.('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    if (state.workspacePollTimer) {
      clearTimeout(state.workspacePollTimer);
      state.workspacePollTimer = null;
    }
  } else if (state.activeProjectId && !projectWorkspaceView?.hidden) {
    refreshFabricaStatus(false);
    scheduleWorkspacePolling();
  }
});

function readSavedWorkspaceViewMode() {
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('fabrica_workspace_view_mode') : null;
    return saved === 'factory' ? 'factory' : 'bento';
  } catch {
    return 'bento';
  }
}

function syncFactoryCanvasState(projectId = state.activeProjectId) {
  if (!projectId) return;
  const bridge = typeof window !== 'undefined' ? window.FabricaFactoryCanvas : null;
  if (!bridge || typeof bridge.syncProjectState !== 'function') return;
  const proj = state.projects.find((p) => p.id === projectId);
  if (!proj) return;
  bridge.syncProjectState({
    project: proj,
    voiceOffsets: proj.localDirty ? [] : computeSceneStartOffsetsSec(proj),
    fabricaStatus: state.fabricaStatus[projectId] || null,
  });
}

function setWorkspaceViewMode(mode, { persist = true } = {}) {
  const wasFactory = state.workspaceViewMode === 'factory';
  const normalized = mode === 'factory' ? 'factory' : 'bento';
  state.workspaceViewMode = normalized;
  if (persist) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('fabrica_workspace_view_mode', normalized);
      }
    } catch {}
  }

  const isFactory = normalized === 'factory';
  if (studioBentoGrid) studioBentoGrid.hidden = isFactory;
  if (factoryCanvasWorkspace) factoryCanvasWorkspace.hidden = !isFactory;
  wsViewBentoBtn?.classList.toggle('is-active', !isFactory);
  wsViewFactoryBtn?.classList.toggle('is-active', isFactory);
  wsViewBentoBtn?.setAttribute?.('aria-pressed', String(!isFactory));
  wsViewFactoryBtn?.setAttribute?.('aria-pressed', String(isFactory));

  const bridge = typeof window !== 'undefined' ? window.FabricaFactoryCanvas : null;
  if (bridge) {
    if (isFactory) syncFactoryCanvasState(state.activeProjectId);
    bridge.setActive?.(isFactory && Boolean(state.activeProjectId) && !projectWorkspaceView?.hidden);
  }
  if (wasFactory && !isFactory && state.activeProjectId && !projectWorkspaceView?.hidden) {
    renderStudioMonitor(getActiveProject());
  }
}

function bindFactoryCanvasBridge(bridge) {
  if (!bridge || typeof bridge.setCallbacks !== 'function') return;
  bridge.setCallbacks({
    onNavigateToBentoStage: (stageKey) => {
      setWorkspaceViewMode('bento');
      if (stageKey && STAGE_ORDER.includes(stageKey)) {
        switchWorkspaceSection(stageKey);
      }
    },
    onRetryRealAction: () => {
      setWorkspaceViewMode('bento');
      switchWorkspaceSection('postproduccion');
    },
  });
  if (state.activeProjectId) {
    syncFactoryCanvasState(state.activeProjectId);
    if (state.workspaceViewMode === 'factory' && !projectWorkspaceView?.hidden) {
      bridge.setActive?.(true);
    }
  }
}

wsViewBentoBtn?.addEventListener('click', () => setWorkspaceViewMode('bento'));
wsViewFactoryBtn?.addEventListener('click', () => setWorkspaceViewMode('factory'));
if (typeof window !== 'undefined') {
  if (window.FabricaFactoryCanvas) bindFactoryCanvasBridge(window.FabricaFactoryCanvas);
  window.addEventListener?.('fabrica-canvas-ready', (evt) => bindFactoryCanvasBridge(evt?.detail || window.FabricaFactoryCanvas));
}

function setHomeView(
  viewKey = 'productions',
  { returnProjectId = undefined, editorialSubtab = null, visualSubtab = null, settingsSection = null } = {},
) {
  const target = ['productions', 'radar', 'editorial', 'visual', 'settings'].includes(viewKey) ? viewKey : 'productions';
  state.activeHomeView = target;
  if (returnProjectId !== undefined) {
    state.returnWorkspaceProjectId = returnProjectId || null;
    if (!returnProjectId) state.returnWorkspaceSection = null;
  } else if (target === 'productions') {
    state.returnWorkspaceProjectId = null;
    state.returnWorkspaceSection = null;
  }

  if (projectWorkspaceView) projectWorkspaceView.hidden = true;
  if (workspaceMain) workspaceMain.hidden = true;
  if (projectsHomeView) projectsHomeView.hidden = false;

  if (homeMain) homeMain.hidden = target !== 'productions';
  if (homeRadarView) homeRadarView.hidden = target !== 'radar';
  if (homeEditorialView) homeEditorialView.hidden = target !== 'editorial';
  if (homeVisualView) homeVisualView.hidden = target !== 'visual';
  if (homeSettingsView) homeSettingsView.hidden = target !== 'settings';

  if (homeReturnWorkspaceBtn) {
    homeReturnWorkspaceBtn.hidden = !state.returnWorkspaceProjectId || target === 'productions';
  }
  if (editorialDialogFeedback) editorialDialogFeedback.hidden = true;

  const navBtns = homePrimaryNav?.querySelectorAll?.('[data-home-view]') || [];
  navBtns.forEach((btn) => {
    const isCurrent = btn.getAttribute('data-home-view') === target;
    if (isCurrent) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute?.('aria-current');
  });
  if (homeOpenSettingsBtn) {
    if (target === 'settings') homeOpenSettingsBtn.setAttribute('aria-current', 'page');
    else homeOpenSettingsBtn.removeAttribute?.('aria-current');
  }

  if (target === 'radar') {
    if (state.editorialRadar) renderEditorialRadar(state.editorialRadar);
    loadEditorialRadar({ refresh: false }).catch(() => {});
  } else if (target === 'editorial') {
    if (editorialSubtab) setEditorialDialogTab(editorialSubtab);
    if (state.editorialCatalog) renderEditorialDialog(state.editorialCatalog);
    loadEditorialCatalog({ sync: false }).catch((err) => {
      showToast(editorialDialogFeedback, err.message, 'error');
    });
  } else if (target === 'visual') {

    if (state.visualSystemCatalog) renderVisualSystemCatalog(state.visualSystemCatalog);
    loadVisualSystemCatalog({ force: false }).catch((err) => {
      showToast(editorialDialogFeedback, err.message, 'error');
    });
  } else if (target === 'settings') {
    const targetSec = settingsSection || state.activeSettingsSection || 'appearance';
    setSettingsSection(targetSec);
    syncThemeControlsUi();
    syncDefaultViewControlUi();
    loadSettingsOverview().catch((err) => {
      renderSettingsOverview({});
      showToast(editorialDialogFeedback, err.message, 'error');
    });
  } else {
    renderProjectsHome();
    renderHomeEditorialPulse();
  }
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}

async function showProjectsHomeScreen(view = 'productions', opts = {}) {
  await flushPendingProjectSave();
  setMonitorExpanded(false);
  stopWorkspacePolling();
  if (typeof window !== 'undefined') {
    window.FabricaFactoryCanvas?.setActive?.(false);
  }
  ttsOutputPlayer?.pause?.();
  studioMonitorVideo?.pause?.();
  setHomeView(view, opts);
  if (view === 'productions') {
    loadHomeEditorialPulse();
  }
}

async function openProjectWorkspace(projectId, initialSection = null, initialViewMode = null) {
  if (state.activeProjectId && state.activeProjectId !== projectId) {
    await flushPendingProjectSave();
  }
  const proj = state.projects.find((p) => p.id === projectId);
  if (!proj) return;

  state.activeProjectId = proj.id;
  state.returnWorkspaceProjectId = null;
  state.returnWorkspaceSection = null;
  delete state.lastAutoStageByProject[proj.id];
  state.userToggledStages[proj.id] = {};

  if (STAGE_ORDER.includes(initialSection)) {
    state.activeSection = initialSection;
  } else {
    state.activeSection = computeRecommendedStage(proj);
  }

  if (projectsHomeView) projectsHomeView.hidden = true;
  if (homeMain) homeMain.hidden = true;
  if (homeRadarView) homeRadarView.hidden = true;
  if (homeEditorialView) homeEditorialView.hidden = true;
  if (homeSettingsView) homeSettingsView.hidden = true;
  if (projectWorkspaceView) projectWorkspaceView.hidden = false;
  if (workspaceMain) workspaceMain.hidden = false;

  if (ttsFeedback) ttsFeedback.hidden = true;
  if (flowRetimeFeedback) flowRetimeFeedback.hidden = true;
  if (mergeFeedback) mergeFeedback.hidden = true;
  if (documentsFeedback) documentsFeedback.hidden = true;
  if (bpRefPlayerBox) bpRefPlayerBox.hidden = true;
  if (bpMediaMeta) bpMediaMeta.hidden = true;
  if (jsonInspectorDrawer) jsonInspectorDrawer.hidden = true;
  if (tiktokMdPreviewDetails) tiktokMdPreviewDetails.open = false;
  if (tiktokMdPreviewCode) tiktokMdPreviewCode.textContent = '';

  const resolvedViewMode =
    initialViewMode === 'factory' || initialViewMode === 'bento'
      ? initialViewMode
      : readSavedWorkspaceViewMode();
  setWorkspaceViewMode(resolvedViewMode, { persist: Boolean(initialViewMode) });

  renderActiveWorkspace(initialSection);
  syncFactoryCanvasState(proj.id);
  refreshFabricaStatus(false);
  scheduleWorkspacePolling();
}

btnBackToProjects?.addEventListener('click', () => showProjectsHomeScreen());

function populateQuickProjectSwitcher() {
  if (!wsQuickProjectSwitcher) return;
  wsQuickProjectSwitcher.innerHTML = state.projects
    .map((p) => {
      const isSel = p.id === state.activeProjectId;
      return `<option value="${escapeHtml(p.id)}"${isSel ? ' selected' : ''}>${escapeHtml(p.name)}</option>`;
    })
    .join('');
}

wsQuickProjectSwitcher?.addEventListener('change', async () => {
  const targetId = wsQuickProjectSwitcher.value;
  if (targetId && targetId !== state.activeProjectId) {
    await openProjectWorkspace(targetId);
  }
});

// En el Estudio de Video IA de 3 zonas, solo el panel de la etapa activa se renderiza
// en el Workbench derecho (hidden=true en las otras 5 etapas -> 0 sobrecarga de layout/paint).
function switchWorkspaceSection(sectionName, focusItem = null) {
  const normalized = STAGE_ORDER.includes(sectionName) ? sectionName : 'textos';
  applyActiveStageTab(normalized);

  const proj = getActiveProject();
  if (proj) {
    state.userToggledStages[proj.id] = state.userToggledStages[proj.id] || {};
    state.userToggledStages[proj.id][normalized] = true;
    alignMonitorWithStage(proj, normalized);
    syncStageDisclosure(proj, { forceSection: normalized });
    renderSceneDetailCard(proj);
  }

  if (normalized === 'investigacion') {
    renderFabricaPanels();
    refreshFabricaStatus(false);
    if (proj?.id) loadProjectResearchDetail(proj.id, false);
  } else if (['historia','documentos','flow','postproduccion'].includes(normalized)) {
    renderFabricaPanels();
    refreshFabricaStatus(false);
  }

  updateTopbarAndFlowStepper();
  scheduleWorkspacePolling();

  if (normalized === 'produccion' && focusItem && String(focusItem).startsWith('scene_')) {
    const scNum = String(focusItem).replace('scene_', '');
    setTimeout(() => {
      const cardEl = document.querySelector?.(`[data-scene-slot="${scNum}"]`);
      cardEl?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }, 60);
  }
}

document.querySelectorAll('[data-ws-nav]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const sec = btn.getAttribute('data-ws-nav');
    if (sec) switchWorkspaceSection(sec);
  });
});

function updateTopbarAndFlowStepper() {
  const proj = getActiveProject();
  if (!proj) return;
  if (wsProjectName) wsProjectName.textContent = proj.name;
  populateQuickProjectSwitcher();

  const pipeline = proj.localDirty ? {} : state.fabricaStatus[proj.id] || {};
  const activeOpStageKey = pipeline.telemetry?.activeOp?.stage || null;
  const overview = pipeline.episodeOverview || null;
  const scenes = proj.blueprint?.escenas || [];
  const flowScenesList = Array.isArray(pipeline.flow?.scenes) ? pipeline.flow.scenes : [];
  const flowReadyCount = flowScenesList.filter((s) => s.file || s.url).length;
  const syncedTakesCount = countReadyVideos(proj);
  const finalBase = getCurrentFinalVideo(proj);
  const dirStageStatus=pipeline.stages?.find(s=>s.id==='production')?.status;
  const directionReady=!proj.localDirty && dirStageStatus==='ready';
  const cut=proj.localDirty ? null : studioCut(pipeline);
  const creative=pipeline.delivery==='creative';
  const voiceDone=isPreparationReady(proj);
  const storyStageStatus=pipeline.stages?.find(s=>s.id==='direction')?.status;
  const storyDone=voiceDone && storyStageStatus==='ready';
  const appearances = presenterProgress(overview);
  const flowDone = !proj.localDirty && (appearances.finished || pipeline.flow?.status === 'ready');
  const montageDone = appearances.finished || Boolean(finalBase);
  const requiredFlowScenesCount = getRequiredFlowScenes(proj).length;
  const researchInfo = pipeline.research || null;
  const researchStatus = researchInfo?.status || (proj.scriptText?.trim() ? 'skipped' : 'pending');
  const researchDone = researchStatus === 'ready';

  const doneByStage = {
    investigacion: researchDone,
    textos: voiceDone,
    historia: storyDone,
    flow: flowDone,
    produccion: montageDone,
    documentos: directionReady,
    postproduccion: Boolean(cut),
  };
  const milestones=[voiceDone,storyDone,directionReady,Boolean(cut)];
  if(!creative)milestones.push(pipeline.stages?.some(s=>s.id==='review'&&s.status==='ready'));
  if(overview?.presenter)milestones.push(flowDone,montageDone);
  const coreDoneCount=milestones.filter(Boolean).length;

  const wordCount = (bpTextInput?.value ?? proj.scriptText ?? '').trim().split(/\s+/).filter(Boolean).length;
  const totalDurSec = formatCleanSec(scenes.reduce((acc, s) => acc + Number(s.duracion_seg || 0), 0));

  const hasBookendOnlyBody = scenes.some((s) => s && s.needsFlow === false);
  const storyPart = proj.blueprint?.storyPartition || null;
  const visualScenesCount = scenes.length - requiredFlowScenesCount;
  const blockRangeLabel = getProjectBlockRangeLabel(proj);
  const summaries = {
    investigacion: researchInfo?.present
      ? `${researchInfo.pillar || 'editorial'} · ${researchInfo.sourcesCount || 0} fuentes · ${researchInfo.wordCount || 0} pal`
      : researchStatus === 'skipped'
        ? 'Opcional (guion directo en 1. Voz)'
        : 'Investigación y guion (1–10 min)',
    textos: proj.localDirty
      ? `Cambios sin calibrar · ${wordCount} pal`
      : voiceDone
        ? storyPart
          ? `${requiredFlowScenesCount} Ciro (${blockRangeLabel}) + ${visualScenesCount} visual · ${totalDurSec}s`
          : hasBookendOnlyBody
            ? `${scenes.length} escenas Bookend · ${totalDurSec}s · voice-clock.json`
            : `${scenes.length} bloques ${blockRangeLabel} · ${totalDurSec}s · voice-clock.json`
        : proj.calibration?.status === 'pending'
          ? 'Escenas pendientes de ajuste'
          : `${wordCount} palabras`,
    historia: storyDone ? 'Dirección · '+(overview?.style||'Estilo libre') : 'Animático y revisión de la historia',
    flow: appearances.summary || (!voiceDone
      ? 'Requiere voz lista'
      : requiredFlowScenesCount === 0 && storyDone
        ? '0/0 clips Flow (100% Modo: visual)'
        : flowDone
          ? `${flowReadyCount}/${flowScenesList.length || requiredFlowScenesCount} clips ${blockRangeLabel} Ciro verificados`
          : flowScenesList.length
            ? `${flowReadyCount}/${flowScenesList.length} clips ${blockRangeLabel} Ciro registrados`
            : storyPart
              ? `Clips ${blockRangeLabel} Ciro (${requiredFlowScenesCount} de ${scenes.length} escenas)`
              : hasBookendOnlyBody
                ? 'Apertura y Cierre Ciro'
                : `Clips ${blockRangeLabel} Ciro (${requiredFlowScenesCount} escenas)`),
    produccion: !voiceDone
      ? 'Requiere escenas de voz'
      : appearances.finished && !finalBase ? 'Historia visual completa' : montageDone
        ? `Video Base · ${finalBase.durationSec || totalDurSec}s · ${scenes.length} escenas`
        : `${syncedTakesCount}/${requiredFlowScenesCount} clips sincronizados`,
    documentos: directionReady ? (overview?.sequences?.length ? overview.sequences.length+' secuencias' : 'Composición continua') : 'Composición y mezcla',
    postproduccion: cut?.statusText || (creative ? 'Video en preparación' : 'Revisión independiente por tramos'),
  };

  const overallPct = Math.round((coreDoneCount / milestones.length) * 100);
  if (wsStageProgressPill) {
    wsStageProgressPill.textContent = `${overallPct}%`;
  }
  if (wsOverallProgressBar) {
    wsOverallProgressBar.value = overallPct;
  }
  if (wsVoiceSummaryLabel) {
    wsVoiceSummaryLabel.textContent =
      proj.voiceId === 'auto' ? 'Voz Ciro auto' : 'Voz Ciro 1.0x';
  }

  STAGE_ORDER.forEach((name) => {
    const key = STAGE_TO_KEY[name];
    const isDone = Boolean(doneByStage[name]);
    const isRunning = activeOpStageKey === key || (name === 'postproduccion' && pipeline.render?.status === 'running');
    const isActive = state.activeSection === name;
    const isSkipped = name === 'investigacion' && researchStatus === 'skipped';
    const isStale =
      (proj.localDirty && name === 'textos') ||
      (!proj.localDirty &&
        ((name === 'investigacion' && researchStatus === 'stale') ||
          (name === 'textos' && proj.calibration?.status === 'stale') ||
          (name === 'historia' && (storyStageStatus === 'stale' || overview?.storyStatus === 'stale')) ||
          (name === 'flow' && pipeline.flow?.status === 'stale') ||
          (name === 'documentos' && dirStageStatus === 'stale') ||
          (name === 'postproduccion' && !cut && (pipeline.preview?.status === 'stale' || pipeline.render?.status === 'stale'))));

    const stageState = isRunning
      ? 'running'
      : isStale
        ? 'stale'
        : isDone
          ? 'done'
          : isSkipped
            ? 'skipped'
            : isActive
              ? 'active'
              : 'pending';

    const step = document.getElementById(`wf-step-${name}`);
    step?.classList.toggle('is-active', isActive);
    step?.classList.toggle('is-done', isDone);
    step?.classList.toggle('is-running', isRunning);
    step?.setAttribute('aria-selected', isActive ? 'true' : 'false');
    step?.setAttribute('tabindex', isActive ? '0' : '-1');
    step?.setAttribute('data-stage-state', stageState);

    const dot = document.getElementById(`stage-dot-${name}`);
    if (dot) {
      dot.textContent = isRunning ? '●' : isStale ? '↻' : isDone ? '✓' : isSkipped ? '–' : isActive ? '●' : '';
    }
    const metaEl = document.getElementById(`stage-meta-${name}`);
    if (metaEl) metaEl.textContent = summaries[name];

    if (isActive && workbenchStageStateBadge) {
      if (isRunning) {
        workbenchStageStateBadge.className = 'meta-tag is-accent';
        workbenchStageStateBadge.textContent = '● En ejecución';
      } else if (isStale) {
        workbenchStageStateBadge.className = 'meta-tag is-warn';
        workbenchStageStateBadge.textContent = '↻ Revisión pendiente';
      } else if (isDone) {
        workbenchStageStateBadge.className = 'meta-tag is-ok';
        workbenchStageStateBadge.textContent = '✓ Completada';
      } else if (isSkipped) {
        workbenchStageStateBadge.className = 'meta-tag';
        workbenchStageStateBadge.textContent = 'Opcional';
      } else {
        workbenchStageStateBadge.className = 'meta-tag is-accent';
        workbenchStageStateBadge.textContent = '● En foco';
      }
    }
  });

  applyActiveStageTab(state.activeSection);
  renderTelemetryPanel(proj);
  renderStudioMonitor(proj);
  renderStudioTimeline(proj);
}

function renderActiveWorkspace(initialSection = null) {
  const proj = getActiveProject();
  if (!proj) return;

  if (bpTextInput) bpTextInput.value = proj.scriptText || '';
  updateBpWordCount();

  if (proj.voiceId && activeVoiceSelect) {
    activeVoiceSelect.value = proj.voiceId;
    renderVoiceCards();
  }

  ttsOutputPlayer?.pause?.();
  if (ttsOutputPlayer) {
    ttsOutputPlayer.removeAttribute('src');
    ttsOutputPlayer.load?.();
  }
  if (playerTrackLabel) playerTrackLabel.textContent = 'Selecciona una escena para escuchar';

  renderUnifiedProductionSection(proj);
  renderFabricaPanels();
  syncStageDisclosure(proj, initialSection ? { forceSection: initialSection } : {});
  updateTopbarAndFlowStepper();
  syncAdaptiveStageLayout(proj, state.activeSection);
}

// ============================================================================
// ETAPA 1: GUION Y SÍNTESIS DE VOZ 1.0x
// ============================================================================
function updateBpWordCount() {
  if (!bpTextInput) return;
  const words = bpTextInput.value.trim().split(/\s+/).filter(Boolean);
  const count = words.length;
  const estScenes = count === 0 ? 0 : Math.max(1, Math.ceil(count / 28));
  if (bpWordCounter) bpWordCounter.textContent = `${count} palabras`;
  if (bpSceneEstimator) bpSceneEstimator.textContent = `~${estScenes} ${estScenes === 1 ? 'bloque ≤ 11s' : 'bloques ≤ 11s'}`;
}

bpTextInput?.addEventListener('input', () => {
  updateBpWordCount();
  const proj = getActiveProject();
  if (!proj) return;

  proj.localDirty = proj.localDirty || proj.scriptText !== bpTextInput.value;
  proj.scriptText = bpTextInput.value;
  proj.stats = proj.stats || {};
  proj.stats.wordCount = bpTextInput.value.trim().split(/\s+/).filter(Boolean).length;
  state.dirtyScriptProjectId = proj.id;

  if (wsSaveStatus) wsSaveStatus.textContent = 'Guardando...';
  renderUnifiedProductionSection(proj);
  renderFabricaPanels();
  updateTopbarAndFlowStepper();

  if (state.saveDebounceTimer) clearTimeout(state.saveDebounceTimer);
  state.saveDebounceTimer = setTimeout(async () => {
    const saved = await flushPendingProjectSave();
    if (saved !== false && wsSaveStatus) wsSaveStatus.textContent = '✓ Guardado';
  }, 650);
});

wsSaveProjectBtn?.addEventListener('click', async () => {
  const proj = getActiveProject();
  if (!proj) return;
  state.dirtyScriptProjectId = proj.id;
  if (wsSaveStatus) wsSaveStatus.textContent = 'Guardando...';
  const saved = await flushPendingProjectSave();
  if (saved !== false && wsSaveStatus) wsSaveStatus.textContent = '✓ Guardado';
});

bpClearBtn?.addEventListener('click', () => {
  if (bpTextInput) {
    bpTextInput.value = '';
    bpTextInput.dispatchEvent(new Event('input'));
  }
  if (bpRefPlayerBox) bpRefPlayerBox.hidden = true;
  if (bpMediaMeta) bpMediaMeta.hidden = true;
});

textosOpenProduccionBtn?.addEventListener('click', () =>
  switchWorkspaceSection('produccion', null, { preserveOpen: true, scroll: true }),
);
produccionGotoTextosBtn?.addEventListener('click', () =>
  switchWorkspaceSection('textos', null, { preserveOpen: true, scroll: true }),
);

bpMediaFileInput?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const proj = getActiveProject();
  const originProjectId = proj?.id || '';

  if (bpMediaMeta) {
    bpMediaMeta.hidden = false;
    bpMediaMeta.textContent = `Transcribiendo ${file.name}...`;
  }

  startLiveProgressPolling({
    mode: 'transcribe',
    projectId: originProjectId,
    initialTitle: 'Transcribiendo locución con IA...',
    initialDetail: `Extrayendo texto de ${file.name}...`,
  });

  try {
    const fileBase64 = await fileToRawBase64(file);
    const res = await fetch('/api/transcribe-media', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: originProjectId,
        fileBase64,
        fileName: file.name,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'Error al transcribir archivo.');

    if (Array.isArray(data.projects)) state.projects = data.projects;

    if (state.activeProjectId === originProjectId) {
      renderActiveWorkspace('textos');
      if (bpTextInput) {
        bpTextInput.value = data.transcript || '';
        updateBpWordCount();
      }
      if (data.referenceWavBase64 && bpRefPlayer && bpRefPlayerBox) {
        bpRefPlayer.src = `data:audio/wav;base64,${data.referenceWavBase64}`;
        bpRefPlayerBox.hidden = false;
      }
      if (bpMediaMeta) {
        bpMediaMeta.hidden = false;
        bpMediaMeta.textContent = `✓ ${file.name} (${data.durationSec}s)`;
      }
      updateTopbarAndFlowStepper();
      showToast(ttsFeedback, `✓ Archivo transcrito al guion (${data.durationSec}s).`, 'success');
    }
  } catch (err) {
    if (bpMediaMeta) bpMediaMeta.textContent = 'Error al transcribir';
    showToast(ttsFeedback, err.message || 'No se pudo transcribir el archivo.', 'error');
  } finally {
    stopLiveProgressPolling(true);
    bpMediaFileInput.value = '';
  }
});

async function generatePreparation(resume = false) {
  if ((await flushPendingProjectSave()) === false) return;
  const proj = getActiveProject();
  if (!proj) return;
  const originProjectId = proj.id;
  const text = (bpTextInput?.value || proj.scriptText || '').trim();
  if (!text) {
    showToast(ttsFeedback, 'Escribe o transcribe primero el guion del proyecto.', 'error');
    return;
  }
  smartBlueprintBtn.disabled = true;
  if (retryPendingScenesBtn) retryPendingScenesBtn.disabled = true;
  updateTopbarAndFlowStepper();
  if (ttsFeedback) ttsFeedback.hidden = true;
  startLiveProgressPolling({
    mode: 'blueprint',
    projectId: originProjectId,
    initialTitle: resume ? 'Reintentando las escenas pendientes...' : 'Preparando bloques 13–15s y voice-clock.json...',
    initialDetail: 'Midiendo locución 1.0x, empaquetando bloques continuos de 13–15s y sellando voice-clock.json.',
  });
  try {
    const res = await fetch('/api/smart-blueprint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: originProjectId,
        voiceId: activeVoiceSelect?.value || proj.voiceId || 'auto',
        text,
        inputMode: 'text',
        resume,
      }),
    });
    const data = await res.json();
    if (Array.isArray(data.projects)) state.projects = data.projects;
    if (!res.ok) throw new Error(data?.error?.message || 'No se pudo completar la preparación.');
    if (state.activeProjectId === originProjectId) {
      const updated = getActiveProject();
      const ready = isPreparationReady(updated);
      renderActiveWorkspace(ready ? null : 'textos');
      refreshFabricaStatus(false);
      showToast(
        ttsFeedback,
        ready
          ? '✓ Escenas listas. Los audios quedan guardados y la siguiente etapa ya está abierta.'
          : 'Hay escenas pendientes. Las escenas válidas están guardadas; puedes reintentar solo las pendientes.',
        ready ? 'success' : 'info',
      );
    }
  } catch (err) {
    try {
      const refresh = await fetch('/api/projects');
      if (refresh.ok) {
        const latest = await refresh.json();
        if (Array.isArray(latest.projects)) state.projects = latest.projects;
      }
    } catch {
      // Preserve original preparation error
    }
    if (state.activeProjectId === originProjectId) {
      renderActiveWorkspace('textos');
      showToast(ttsFeedback, err.message || 'Error durante la preparación.', 'error');
    }
  } finally {
    stopLiveProgressPolling(true);
    smartBlueprintBtn.disabled = false;
    if (retryPendingScenesBtn) retryPendingScenesBtn.disabled = false;
    updateTopbarAndFlowStepper();
  }
}

smartBlueprintBtn?.addEventListener('click', () => generatePreparation(false));
retryPendingScenesBtn?.addEventListener('click', () => generatePreparation(true));

function updateJsonViewerContent(proj) {
  if (!bpJsonViewer) return;
  const blueprint = isPreparationReady(proj) ? proj.blueprint : null;
  bpJsonViewer.value = blueprint ? JSON.stringify(blueprint, null, 2) : '';
  if (kpiAcoustics) {
    kpiAcoustics.textContent = blueprint
      ? `${blueprint.total_escenas || blueprint.escenas?.length || 0} escenas · ${blueprint.duracion_total_seg || 60}s`
      : 'Flow JSON';
  }
}

toggleJsonDrawerBtn?.addEventListener('click', () => {
  if (!jsonInspectorDrawer) return;
  jsonInspectorDrawer.hidden = !jsonInspectorDrawer.hidden;
  if (!jsonInspectorDrawer.hidden) updateJsonViewerContent(getActiveProject());
});

closeJsonDrawerBtn?.addEventListener('click', () => {
  if (jsonInspectorDrawer) jsonInspectorDrawer.hidden = true;
});

async function copyActiveJsonToClipboard(triggerBtn) {
  if (!bpJsonViewer?.value) updateJsonViewerContent(getActiveProject());
  if (!bpJsonViewer?.value) return;
  try {
    await navigator.clipboard.writeText(bpJsonViewer.value);
    if (triggerBtn) {
      const orig = triggerBtn.textContent;
      triggerBtn.textContent = '✓ Copiado';
      setTimeout(() => {
        triggerBtn.textContent = orig;
      }, 1500);
    }
  } catch {}
}

copyJsonBtn?.addEventListener('click', () => copyActiveJsonToClipboard(copyJsonBtn));
drawerCopyJsonBtn?.addEventListener('click', () => copyActiveJsonToClipboard(drawerCopyJsonBtn));

// ============================================================================
// ETAPA 3: MONTAJE Y SINCRONIZACIÓN
// ============================================================================
function inferSceneNumberFromFileNameUi(fileName, proj) {
  const match = String(fileName || '').match(/(?:scene|escena)[-_ ]?0*(\d+)/i);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isInteger(num) || num <= 0) return null;
  const escenas = proj?.blueprint?.escenas || [];
  return escenas.some((e) => Number(e?.escena) === num && e?.needsFlow !== false) ? num : null;
}

function getPendingFlowSyncScenes(proj) {
  if (!proj || !isPreparationReady(proj)) return [];
  const required = getRequiredFlowScenes(proj);
  const flowScenesState = state.fabricaStatus[proj.id]?.flow?.scenes || [];
  const readyByNum = new Map();
  for (const fsRow of flowScenesState) {
    if (fsRow && fsRow.status === 'ready' && fsRow.file) {
      readyByNum.set(Number(fsRow.scene), fsRow);
    }
  }
  const pending = [];
  for (const sc of required) {
    const scNum = Number(sc.escena);
    const flowRow = readyByNum.get(scNum);
    if (!flowRow) continue;
    const activeTake = getSelectedCurrentTake(proj, String(scNum));
    if (!activeTake) {
      pending.push(flowRow);
      continue;
    }
    const isFromFlowDir = /(?:^|[\\/])02-flow(?:[\\/]|$)/.test(String(flowRow.file || ''));
    if (activeTake.origVideoSha256 && flowRow.sha256) {
      if (activeTake.origVideoSha256 !== flowRow.sha256) pending.push(flowRow);
    } else if (isFromFlowDir && flowRow.file) {
      const flowBase = String(flowRow.file).split(/[\\/]/).pop();
      if (activeTake.origUploadName && flowBase && activeTake.origUploadName !== flowBase) {
        pending.push(flowRow);
      }
    }
  }
  return pending;
}

function renderUnifiedProductionSection(proj) {
  const bp = proj?.blueprint;
  const escenas = bp?.escenas || [];
  const meta = proj?.sessionMeta || {
    sceneWavs: proj?.sceneWavs || [],
    takesByScene: {},
    selectedTakeByScene: {},
    finalVideo: null,
  };
  const sceneWavs = proj?.sceneWavs || meta.sceneWavs || [];
  const finalVideo = getCurrentFinalVideo(proj);
  renderDocumentsSection(proj);
  renderPreparationSection(proj);

  if (!isPreparationReady(proj) || !bp || escenas.length === 0 || !proj.masterWavFileName) {
    if (mergeRenderBtn) {
      mergeRenderBtn.disabled = true;
      mergeRenderBtn.removeAttribute('data-montage-action');
      mergeRenderBtn.textContent = '⚡ Unir Video Base';
    }
    if (mergeResultBox) mergeResultBox.hidden = true;
    if (mergedStreamCopyBadge) mergedStreamCopyBadge.hidden = true;
    if (produccionEmptyState) produccionEmptyState.hidden = false;
    if (produccionMainContent) produccionMainContent.hidden = true;
    return;
  }

  if (produccionEmptyState) produccionEmptyState.hidden = true;
  if (produccionMainContent) produccionMainContent.hidden = false;

  const cutsArr = escenas.map((s) => Number(s.duracion_seg || 10));
  const totalSec = formatCleanSec(cutsArr.reduce((a, b) => a + b, 0));
  const cutsStr = cutsArr.map((s) => `${formatCleanSec(s)}s`).join('·');
  const totalWords = escenas.reduce(
    (acc, s) => acc + String(s.copy || '').trim().split(/\s+/).filter(Boolean).length,
    0,
  );

  if (kpiDuration) kpiDuration.textContent = `${totalSec}s`;
  if (kpiScenes) kpiScenes.textContent = `${escenas.length} esc (${cutsStr})`;
  if (kpiWords) kpiWords.textContent = `${totalWords} pal.`;

  const requiredFlowScenes = getRequiredFlowScenes(proj);
  const readyCount = countReadyVideos(proj);
  const visualBodyCount = escenas.length - requiredFlowScenes.length;
  const flowScenesState = state.fabricaStatus[proj?.id]?.flow?.scenes || [];
  const missingFlowSet = new Set(
    flowScenesState.filter((s) => s.status === 'missing_video').map((s) => Number(s.scene)),
  );
  const missingFlowCount = missingFlowSet.size;
  const pendingFlowScenes = getPendingFlowSyncScenes(proj);
  const pendingFlowMap = new Map(pendingFlowScenes.map((row) => [Number(row.scene), row]));
  const pendingSyncCount = pendingFlowScenes.length;
  const coveredAfterSyncCount = requiredFlowScenes.filter((sc) => {
    const scNum = Number(sc.escena);
    return (
      Boolean(getSelectedCurrentTake(proj, String(scNum))) ||
      pendingFlowMap.has(scNum) ||
      missingFlowSet.has(scNum)
    );
  }).length;
  const canMergeAfterSync =
    requiredFlowScenes.length === 0 || coveredAfterSyncCount >= requiredFlowScenes.length;
  const canMergeWithMissing =
    requiredFlowScenes.length > 0 &&
    missingFlowCount > 0 &&
    requiredFlowScenes.every((sc) => {
      const scNum = Number(sc.escena);
      return Boolean(getSelectedCurrentTake(proj, String(scNum))) || missingFlowSet.has(scNum);
    });
  if (retimeReadyCounter) {
    const savedVisualSec = Number(bp?.storyPartition?.visualDurationSec || 0);
    const savedFlowSuffix = savedVisualSec > 0 ? ` · -${Math.round(savedVisualSec)}s Flow` : '';
    retimeReadyCounter.textContent =
      pendingSyncCount > 0
        ? `${readyCount}/${requiredFlowScenes.length} sincronizados · ${pendingSyncCount} listos en disco`
        : visualBodyCount > 0
          ? `${readyCount}/${requiredFlowScenes.length} clips Ciro listos · ${visualBodyCount} en Cuerpo Visual (sin Flow)${savedFlowSuffix}`
          : missingFlowCount > 0 && readyCount < requiredFlowScenes.length
            ? `${readyCount}/${requiredFlowScenes.length} escenas con video (${requiredFlowScenes.length - readyCount} en Visual)`
            : `${readyCount}/${requiredFlowScenes.length} escenas con video`;
  }
  if (mergeRenderBtn) {
    if (pendingSyncCount > 0 && escenas.length > 0 && canMergeAfterSync) {
      mergeRenderBtn.disabled = false;
      mergeRenderBtn.textContent = `⚡ Sincronizar ${pendingSyncCount} y Unir Base`;
      mergeRenderBtn.setAttribute('data-montage-action', 'run');
    } else if (pendingSyncCount > 0 && escenas.length > 0) {
      mergeRenderBtn.disabled = false;
      mergeRenderBtn.textContent = `⚡ Sincronizar ${pendingSyncCount} en disco`;
      mergeRenderBtn.setAttribute('data-montage-action', 'sync-batch');
    } else {
      mergeRenderBtn.removeAttribute('data-montage-action');
      mergeRenderBtn.textContent = '⚡ Unir Video Base';
      mergeRenderBtn.disabled =
        escenas.length === 0 || (readyCount !== requiredFlowScenes.length && !canMergeWithMissing);
    }
  }

  if (finalVideo?.url) {
    if (mergeResultBox) mergeResultBox.hidden = false;
    if (mergedStreamCopyBadge) {
      mergedStreamCopyBadge.hidden = !(
        finalVideo.streamCopyUsed === true || finalVideo.mergeMode === 'stream-copy'
      );
    }
    if (mergedFinalVideo && mergedFinalVideo.getAttribute('src') !== finalVideo.url) {
      mergedFinalVideo.src = finalVideo.url;
    }
    if (mergedFinalMeta) {
      const incCount = Array.isArray(finalVideo.scenesIncluded)
        ? finalVideo.scenesIncluded.length
        : finalVideo.scenesIncluded || readyCount;
      mergedFinalMeta.textContent = `${formatCleanSec(finalVideo.durationSec || totalSec)}s · ${incCount}/${escenas.length} escenas · 24fps CFR + FLAC 1.0x sin deriva`;
    }
    if (mergedFinalDl) {
      mergedFinalDl.href = finalVideo.url;
      mergedFinalDl.download = finalVideo.fileName || 'video-final-voz-ciro.mp4';
    }
  } else {
    if (mergeResultBox) mergeResultBox.hidden = true;
    if (mergedStreamCopyBadge) mergedStreamCopyBadge.hidden = true;
    if (mergedFinalVideo) {
      mergedFinalVideo.pause?.();
      mergedFinalVideo.removeAttribute('src');
    }
  }

  if (!sceneSlotsGrid) return;
  const hasBookendBody = escenas.some((item) => item && item.needsFlow === false);
  const hasStoryPartition = Boolean(bp?.storyPartition);
  sceneSlotsGrid.innerHTML = escenas
    .map((sc, idx) => {
      const scNum = Number(sc.escena || idx + 1);
      const scKey = String(scNum);
      const dur = Number(sc.duracion_seg || 10);
      const calBlock = hasStoryPartition ? null : proj?.calibration?.scenes?.[idx]?.calibratedBlock;
      const needsFlow = (sc.needsFlow ?? calBlock?.needsFlow) !== false;
      const sceneBadgeLabel = formatSceneBookendLabel(sc, calBlock, null, idx, escenas.length, hasBookendBody);
      const ini = Number(sc.tiempos_voz_seg?.inicio_voz ?? calBlock?.inicio_voz_seg ?? 0).toFixed(2);
      const fin = Number(sc.tiempos_voz_seg?.fin_voz ?? calBlock?.fin_voz_seg ?? dur - 0.14).toFixed(2);
      const sw = sceneWavs.find((w) => Number(w.escena) === scNum);
      const wavUrl = sw?.url || '';

      const takes = (meta.takesByScene?.[scKey] || []).filter((take) => !take.stale);
      const activeTake = getSelectedCurrentTake(proj, scKey);
      const pendingFlow = pendingFlowMap.get(scNum) || null;
      const viewMode = state.sceneViewMode[scKey] || 'synced';

      const takesPillsHtml = takes
        .map((t) => {
          const isSel = t.takeId === (activeTake?.takeId || '');
          const errTag =
            t.errorResidualMs !== null &&
            t.errorResidualMs !== undefined &&
            Number.isFinite(Number(t.errorResidualMs))
              ? `<span class="take-residual-err" title="Error residual medio en anclas fonéticas">±${Math.round(Number(t.errorResidualMs))}ms</span>`
              : '';
          return `
            <div class="take-pill-group${isSel ? ' is-selected' : ''}">
              <button
                type="button"
                class="take-select-btn"
                data-select-take="${escapeHtml(t.takeId)}"
                data-take-scene="${scNum}"
              >
                <span>${isSel ? '★' : '○'} ${escapeHtml(t.label)}</span>
                <span class="take-fluidez">${t.fluidezPct != null ? `${Number(t.fluidezPct)}%` : '—'}</span>
                ${errTag}
              </button>
              <button
                type="button"
                class="take-del-btn"
                data-delete-take="${escapeHtml(t.takeId)}"
                data-delete-label="${escapeHtml(t.label)}"
                data-delete-scene="${scNum}"
                aria-label="Eliminar ${escapeHtml(t.label)}"
              >✕</button>
            </div>
          `;
        })
        .join('');

      const activeVideoSrc = activeTake
        ? viewMode === 'orig'
          ? activeTake.origVideoUrl
          : activeTake.syncedVideoUrl
        : '';

      const activeVisualWarnCount = activeTake
        ? Number(activeTake.mandatoryVisualWindowsCount || 0) > 0
          ? Number(activeTake.mandatoryVisualWindowsCount)
          : Number(activeTake.omisionesCount || 0)
        : 0;
      const activeVisualWarnBadgeHtml =
        activeVisualWarnCount > 0
          ? `<span class="asset-pill is-warn" data-take-visual-warning="${scNum}">⚠ ${activeVisualWarnCount} ${activeVisualWarnCount === 1 ? 'tramo' : 'tramos'} en Modo: visual</span>`
          : '';

      const pendingDiskBarHtml = pendingFlow
        ? `
          <div class="slot-disk-ready-bar" data-disk-ready-scene="${scNum}">
            <div class="slot-disk-ready-info">
              <span class="asset-pill is-disk">Clip Flow listo en disco</span>
              <span class="meta-text">${escapeHtml(String(pendingFlow.file).split(/[\\/]/).pop() || `scene-${scNum}.mp4`)}</span>
            </div>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              data-sync-flow-scene="${scNum}"
              data-sync-flow-file="${escapeHtml(pendingFlow.file)}"
              data-sync-flow-name="${escapeHtml(String(pendingFlow.file).split(/[\\/]/).pop() || `scene-${scNum}.mp4`)}"
            >Sincronizar escena</button>
          </div>
        `
        : '';

      const emotionKey = String(sc.emocion_principal || sc.registro_voz || 'normal').toLowerCase();
      const emotionOptions = [
        { key: 'normal', label: '🎙️ Normal' },
        { key: 'susurrando', label: '🤫 Susurrando' },
        { key: 'triste', label: '😢 Triste' },
        { key: 'alegre', label: '😄 Alegre' },
        { key: 'riendo', label: '😂 Riendo' },
        { key: 'gritando', label: '🔥 Gritando' },
      ];
      const emotionSelectHtml = `
        <select
          class="btn btn-secondary btn-xs"
          data-change-scene-emotion="${scNum}"
          aria-label="Emoción principal de Escena ${scNum}"
        >
          ${emotionOptions
            .map((opt) => `<option value="${opt.key}"${opt.key === emotionKey ? ' selected' : ''}>${opt.label}</option>`)
            .join('')}
        </select>
      `;

      return `
        <article class="scene-slot-card${takes.length > 0 ? ' has-takes' : ''}" data-scene-slot="${scNum}" data-needs-flow="${needsFlow ? 'true' : 'false'}">
          <header class="card-bar">
            <div class="bar-title-group">
              <span class="scene-badge">${escapeHtml(sceneBadgeLabel)} · ${formatCleanSec(dur)}s</span>
              ${emotionSelectHtml}
              <span class="meta-tag">${ini}s–${fin}s</span>
              ${
                !needsFlow
                  ? `<span class="asset-pill is-generated">1/24s · Sin Flow</span>`
                  : takes.length > 0
                    ? `<span class="asset-pill is-final">✓ ${takes.length} ${takes.length === 1 ? 'toma' : 'tomas'}</span>`
                    : pendingFlow
                      ? `<span class="asset-pill is-disk">Clip Flow listo en disco</span>`
                      : `<span class="asset-pill is-generated">WAV 1.0x</span>`
              }
              ${activeVisualWarnBadgeHtml}
            </div>

            <div class="export-group">
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                data-play-scene-wav="${escapeHtml(wavUrl)}"
                data-play-scene-num="${scNum}"
                data-play-scene-dur="${dur}"
                ${wavUrl ? '' : 'disabled'}
              >▶ Voz</button>
              ${
                needsFlow
                  ? `
              <input
                type="file"
                id="slot-file-input-${scNum}"
                accept=".mp4,.mov,video/*"
                multiple
                class="visually-hidden"
                data-slot-input="${scNum}"
              >
              <label for="slot-file-input-${scNum}" class="btn btn-primary btn-xs">
                + Clip
              </label>
              `
                  : ''
              }
            </div>
          </header>

          <p class="slot-copy-text">${escapeHtml(sc.copy)}</p>

          ${
            !needsFlow
              ? `<div class="slot-visual-body-notice">Animación continua sin clip de Google Flow.</div>`
              : `
                ${pendingDiskBarHtml}
                ${
                  activeTake
                    ? `
                <div class="takes-section">
                  <div class="takes-pills-bar">
                    <div class="takes-pills-list">${takesPillsHtml}</div>
                    <div class="export-group">
                      <button
                        type="button"
                        class="btn btn-ghost btn-xs"
                        data-toggle-view="${scNum}"
                      >${viewMode === 'orig' ? 'Original Flow' : 'Sincronizado 1.0x'}</button>
                      ${
                        activeVideoSrc
                          ? `<button type="button" class="btn btn-secondary btn-xs" data-preview-take-url="${escapeHtml(activeVideoSrc)}" data-preview-take-label="Escena ${scNum} (${viewMode === 'orig' ? 'Original' : '1.0x'})">▶ Monitor</button>`
                          : ''
                      }
                    </div>
                  </div>
                </div>
              `
                    : !pendingFlow
                      ? `
                <label for="slot-file-input-${scNum}" class="slot-empty-drop">
                  <span>Arrastra o sube el clip de Flow para <strong>Escena ${scNum}</strong></span>
                </label>
              `
                      : ''
                }
              `
          }
        </article>
      `;
    })
    .join('');

  sceneSlotsGrid.querySelectorAll('[data-sync-flow-scene]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const scNum = Number(btn.getAttribute('data-sync-flow-scene') || 0);
      const flowFile = btn.getAttribute('data-sync-flow-file') || '';
      const flowName = btn.getAttribute('data-sync-flow-name') || `scene-${scNum}.mp4`;
      if (!proj?.id || !scNum || !flowFile) return;
      await syncFlowClipFromDiskForScene(proj, scNum, flowFile, flowName, btn);
    });
  });

  sceneSlotsGrid.querySelectorAll('[data-play-scene-wav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const num = Number(btn.getAttribute('data-play-scene-num'));
      selectMonitorScene(num, 'wav', true);
    });
  });

  sceneSlotsGrid.querySelectorAll('[data-preview-take-url]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = btn.closest?.('[data-scene-slot]');
      const scNum = Number(card?.getAttribute?.('data-scene-slot') || 0);
      if (scNum > 0) {
        const mode = state.sceneViewMode[String(scNum)] === 'orig' ? 'flow' : 'sync';
        selectMonitorScene(scNum, mode, true);
      } else {
        selectMonitorCustomMedia(
          'video',
          btn.getAttribute('data-preview-take-url'),
          btn.getAttribute('data-preview-take-label') || 'Toma sincronizada',
          'custom',
          true,
        );
      }
    });
  });

  sceneSlotsGrid.querySelectorAll('[data-change-scene-emotion]').forEach((sel) => {
    sel.addEventListener('change', async (e) => {
      const scNum = Number(sel.getAttribute('data-change-scene-emotion') || 0);
      const emotion = String(e.target.value || 'normal').toLowerCase();
      if (!scNum || !proj?.id) return;

      sel.disabled = true;
      startLiveProgressPolling({
        mode: 'blueprint',
        projectId: proj.id,
        initialTitle: `Regenerando Escena ${scNum} (${emotion.toUpperCase()})...`,
        initialDetail: `Sintetizando voz clonada 1.0x para ${emotion}...`,
      });

      try {
        const res = await fetch('/api/smart-blueprint/scene-emotion', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: proj.id,
            sceneNumber: scNum,
            emotion,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || `No se pudo actualizar la Escena ${scNum}.`);
        if (Array.isArray(data.projects)) state.projects = data.projects;

        const updated = getActiveProject();
        if (updated) {
          renderUnifiedProductionSection(updated);
          renderPreparationSection(updated);
          updateTopbarAndFlowStepper();
          const sw = (updated.sceneWavs || []).find((w) => Number(w.escena) === scNum);
          if (sw?.url) {
            setActivePlayerSource(
              `${sw.url}?t=${Date.now()}`,
              `Escena ${scNum} (${sw.duracion_seg}s · ${emotion}) · ${updated.name}`,
              '',
              true,
            );
          }
          const ready = isPreparationReady(updated);
          switchWorkspaceSection('textos');
          showToast(
            ttsFeedback,
            ready
              ? `✓ Escena ${scNum} regenerada. Actualiza el clip y el montaje para esta revisión.`
              : `La escena ${scNum} necesita más ajuste.`,
            ready ? 'success' : 'info',
          );
        }
      } catch (err) {
        showToast(flowRetimeFeedback, err.message || 'Error al regenerar emoción de escena.', 'error');
        renderUnifiedProductionSection(getActiveProject() || proj);
      } finally {
        stopLiveProgressPolling(true);
      }
    });
  });

  sceneSlotsGrid.querySelectorAll('[data-slot-input]').forEach((inp) => {
    inp.addEventListener('change', async (e) => {
      const scNum = inp.getAttribute('data-slot-input');
      const files = e.target.files;
      if (files && files.length > 0) await uploadAndSyncVideosForScene(files, scNum);
      inp.value = '';
    });
  });

  sceneSlotsGrid.querySelectorAll('[data-scene-slot]').forEach((card) => {
    const scNum = card.getAttribute('data-scene-slot');
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      card.style.borderColor = 'var(--accent)';
    });
    card.addEventListener('dragleave', () => {
      card.style.borderColor = '';
    });
    card.addEventListener('drop', async (e) => {
      e.preventDefault();
      card.style.borderColor = '';
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) await uploadAndSyncVideosForScene(files, scNum);
    });
  });

  sceneSlotsGrid.querySelectorAll('[data-select-take]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const takeId = btn.getAttribute('data-select-take');
      const scNum = btn.getAttribute('data-take-scene');
      if (!proj?.masterWavFileName || !takeId || !scNum) return;

      const res = await fetch('/api/flow-scene-take/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: proj.id,
          selectedWavFileName: proj.masterWavFileName,
          escena: Number(scNum),
          takeId,
        }),
      });
      const data = await res.json();
      if (res.ok && Array.isArray(data.projects)) {
        state.projects = data.projects;
        const updatedProj = getActiveProject();
        renderUnifiedProductionSection(updatedProj);
        updateTopbarAndFlowStepper();
        const curMon = state.monitorSelectionByProject[proj.id];
        if (curMon?.key === 'scenes' && Number(curMon.sceneNum) === Number(scNum)) {
          renderStudioMonitor(updatedProj, { autoPlay: false });
        }
      }
    });
  });

  sceneSlotsGrid.querySelectorAll('[data-delete-take]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const takeId = btn.getAttribute('data-delete-take');
      const takeLabel = btn.getAttribute('data-delete-label') || 'esta toma';
      const scNum = btn.getAttribute('data-delete-scene');
      if (!proj?.masterWavFileName || !takeId || !scNum) return;

      openConfirmDeleteDialog({
        title: `Eliminar ${takeLabel} (Escena ${scNum})`,
        message: `¿Deseas eliminar ${takeLabel} de la Escena ${scNum}?`,
        scope: 'Se quitará esta toma de la selección activa.',
        onConfirm: async () => {
          const res = await fetch('/api/flow-scene-take/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              projectId: proj.id,
              selectedWavFileName: proj.masterWavFileName,
              escena: Number(scNum),
              takeId,
            }),
          });
          const data = await res.json();
          if (res.ok && Array.isArray(data.projects)) {
            state.projects = data.projects;
            renderUnifiedProductionSection(getActiveProject());
            updateTopbarAndFlowStepper();
          }
        },
      });
    });
  });

  sceneSlotsGrid.querySelectorAll('[data-toggle-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const scKey = String(btn.getAttribute('data-toggle-view'));
      state.sceneViewMode[scKey] = state.sceneViewMode[scKey] === 'orig' ? 'synced' : 'orig';
      renderUnifiedProductionSection(getActiveProject());
    });
  });
}

previewBaseInMonitorBtn?.addEventListener('click', () => {
  const proj = getActiveProject();
  const baseVideo = getCurrentFinalVideo(proj);
  if (proj && baseVideo?.url) {
    state.monitorSelectionByProject[proj.id] = {
      key: 'base',
      label: 'Montaje Base',
      kind: 'video',
      url: baseVideo.url,
    };
    renderStudioMonitor(proj, { autoPlay: true });
  }
});

function setSceneSlotProcessing(sceneNum, isProcessing, statusText = 'Sincronizando con Voz 1.0x...') {
  document.querySelectorAll('.scene-slot-card.is-processing').forEach((el) => {
    if (!isProcessing || String(el.getAttribute('data-scene-slot')) !== String(sceneNum)) {
      el.classList.remove('is-processing');
      el.querySelector('.slot-processing-banner')?.remove();
    }
  });
  if (!isProcessing || !sceneNum || sceneNum === 'auto') return;
  const card = document.querySelector?.(`.scene-slot-card[data-scene-slot="${sceneNum}"]`);
  if (!card) return;
  card.classList.add('is-processing');
  let banner = card.querySelector('.slot-processing-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.className = 'slot-processing-banner';
    banner.innerHTML = `<span class="spinner-ring" aria-hidden="true"></span><span class="slot-proc-text"></span>`;
    card.prepend(banner);
  }
  const txt = banner.querySelector('.slot-proc-text');
  if (txt) txt.textContent = statusText;
}

async function syncFlowClipFromDiskForScene(proj, scNum, flowFilePath, flowFileName, triggerBtn = null) {
  if (!proj || !isPreparationReady(proj) || !proj.masterWavFileName || !flowFilePath) return;
  const originProjectId = proj.id;
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Sincronizando...';
  }
  if (flowRetimeFeedback) flowRetimeFeedback.hidden = true;

  startLiveProgressPolling({
    mode: 'retime',
    projectId: originProjectId,
    initialTitle: `Sincronizando Escena ${scNum} desde 02-flow/...`,
    initialDetail: `Alineación fonética wav2vec2 sin copiar ni subir Base64 (${flowFileName})...`,
    activeSceneSlot: String(scNum),
  });

  try {
    const res = await fetch('/api/flow-video-retime', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: originProjectId,
        targetScene: Number(scNum),
        videoFilePath: flowFilePath,
        videoFileName: flowFileName,
        selectedWavFileName: proj.masterWavFileName,
        preferLatestTake: true,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `Error al sincronizar Escena ${scNum}.`);
    if (Array.isArray(data.projects)) state.projects = data.projects;

    if (state.activeProjectId === originProjectId) {
      const updated = getActiveProject();
      renderUnifiedProductionSection(updated);
      refreshFabricaStatus(false);
      updateTopbarAndFlowStepper();
      showToast(
        flowRetimeFeedback,
        `✓ Escena ${data.escena} sincronizada desde disco (${data.take?.label || 'Toma'} · ${data.take?.fluidezPct ?? 92}%).`,
        'success',
      );
    }
  } catch (err) {
    setSceneSlotProcessing(String(scNum), false);
    showToast(flowRetimeFeedback, err.message || `Error al sincronizar Escena ${scNum}.`, 'error');
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = 'Sincronizar escena';
    }
    setTimeout(() => {
      setSceneSlotProcessing(null, false);
      stopLiveProgressPolling(true);
    }, 600);
  }
}

async function uploadAndSyncVideosForScene(fileList, targetScene = 'auto') {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  const proj = getActiveProject();
  if (!proj || !isPreparationReady(proj) || !proj.masterWavFileName) {
    showToast(flowRetimeFeedback, 'Primero genera la Voz 1.0x + Escenas de este proyecto.', 'error');
    return;
  }

  const originProjectId = proj.id;
  if (flowRetimeFeedback) flowRetimeFeedback.hidden = true;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const batchLabel = files.length > 1 ? `Video ${i + 1}/${files.length}` : '';
    const inferredScene = targetScene === 'auto' ? inferSceneNumberFromFileNameUi(file.name, proj) : null;
    const resolvedTargetScene = inferredScene !== null ? inferredScene : targetScene;

    startLiveProgressPolling({
      mode: 'retime',
      projectId: originProjectId,
      initialTitle: `Sincronizando ${file.name}...`,
      initialDetail:
        resolvedTargetScene === 'auto'
          ? 'Detectando escena y alineando fonéticamente con tu voz 1.0x...'
          : `Alineando Escena ${resolvedTargetScene} con wav2vec2 sobre WAV 1.0x...`,
      batchText: batchLabel,
      activeSceneSlot: String(resolvedTargetScene),
    });

    try {
      const canSendBinary =
        (typeof Blob !== 'undefined' && file instanceof Blob) ||
        file instanceof ArrayBuffer ||
        ArrayBuffer.isView(file) ||
        typeof file?.arrayBuffer === 'function';

      let res;
      if (canSendBinary) {
        const headers = {
          'Content-Type': 'application/octet-stream',
          'X-Project-Id': originProjectId,
          'X-Scene': String(resolvedTargetScene),
          'X-File-Name': encodeURIComponent(file.name || 'flow_clip.mp4'),
          'X-Master-Wav': encodeURIComponent(proj.masterWavFileName || ''),
        };
        res = await fetch('/api/flow-video-retime', {
          method: 'POST',
          headers,
          body: file,
        });
      } else {
        const videoBase64 = await fileToRawBase64(file);
        res = await fetch('/api/flow-video-retime', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: originProjectId,
            videoBase64,
            videoFileName: file.name,
            targetScene: resolvedTargetScene,
            selectedWavFileName: proj.masterWavFileName,
          }),
        });
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || `Error al sincronizar ${file.name}`);
      if (Array.isArray(data.projects)) state.projects = data.projects;

      if (state.activeProjectId === originProjectId) {
        const updated = getActiveProject();
        renderUnifiedProductionSection(updated);
        refreshFabricaStatus(false);
        updateTopbarAndFlowStepper();
        showToast(
          flowRetimeFeedback,
          `✓ Escena ${data.escena} sincronizada (${data.take?.label || 'Toma'}).`,
          'success',
        );
      }
    } catch (err) {
      setSceneSlotProcessing(String(resolvedTargetScene), false);
      showToast(flowRetimeFeedback, err.message || 'Error al sincronizar video.', 'error');
    }
  }

  setTimeout(() => {
    setSceneSlotProcessing(null, false);
    stopLiveProgressPolling(true);
  }, 600);
}

flowBatchVideoInput?.addEventListener('change', async (e) => {
  const files = e.target.files;
  if (files && files.length > 0) await uploadAndSyncVideosForScene(files, 'auto');
  flowBatchVideoInput.value = '';
});

mergeRenderBtn?.addEventListener('click', async () => {
  const proj = getActiveProject();
  const totalEscenas = proj?.blueprint?.escenas?.length || 0;
  const requiredFlowScenes = proj ? getRequiredFlowScenes(proj) : [];
  const requiredFlowCount = requiredFlowScenes.length;
  const readyVideos = proj ? countReadyVideos(proj) : 0;
  const pendingSyncScenes = proj ? getPendingFlowSyncScenes(proj) : [];
  const pendingFlowMap = new Map(pendingSyncScenes.map((row) => [Number(row.scene), row]));
  const missingFlowSet = new Set(
    (state.fabricaStatus[proj?.id]?.flow?.scenes || [])
      .filter((s) => s.status === 'missing_video')
      .map((s) => Number(s.scene)),
  );
  const missingFlowCount = missingFlowSet.size;
  const coveredAfterSyncCount = requiredFlowScenes.filter((sc) => {
    const scNum = Number(sc.escena);
    return (
      Boolean(getSelectedCurrentTake(proj, String(scNum))) ||
      pendingFlowMap.has(scNum) ||
      missingFlowSet.has(scNum)
    );
  }).length;
  const canMergeAfterSync = requiredFlowCount === 0 || coveredAfterSyncCount >= requiredFlowCount;
  const isOneClickRun = pendingSyncScenes.length > 0 && canMergeAfterSync;
  const isPartialSyncOnly = pendingSyncScenes.length > 0 && !canMergeAfterSync;
  const allowMissingScenes =
    requiredFlowCount > 0 && missingFlowCount > 0 && coveredAfterSyncCount >= requiredFlowCount;
  if (
    !proj ||
    !isPreparationReady(proj) ||
    !proj.masterWavFileName ||
    totalEscenas === 0 ||
    (!isOneClickRun && !isPartialSyncOnly && readyVideos !== requiredFlowCount && !allowMissingScenes)
  ) {
    return;
  }

  const originProjectId = proj.id;
  const origText = mergeRenderBtn.textContent;
  mergeRenderBtn.disabled = true;
  mergeRenderBtn.textContent = isOneClickRun
    ? 'Sincronizando y uniendo...'
    : isPartialSyncOnly
      ? 'Sincronizando clips...'
      : 'Ensamblando...';
  if (mergeFeedback) mergeFeedback.hidden = true;

  startLiveProgressPolling({
    mode: isOneClickRun ? 'montage' : isPartialSyncOnly ? 'retime' : 'merge',
    projectId: originProjectId,
    initialTitle: isOneClickRun
      ? `Sincronizando ${pendingSyncScenes.length} clips y uniendo «${proj.name}»...`
      : isPartialSyncOnly
        ? `Sincronizando ${pendingSyncScenes.length} clips listos en disco...`
        : `Ensamblando Video Base (.MP4) de «${proj.name}»...`,
    initialDetail: isOneClickRun
      ? 'Extracción 16k + fonética wav2vec2 + CFR 24fps + unión stream-copy...'
      : isPartialSyncOnly
        ? 'Alineando los clips disponibles en 02-flow/ sin Base64...'
        : allowMissingScenes
          ? 'Uniendo tomas disponibles + huecos negros en 24fps CFR + FLAC 1.0x sin deriva (se cubrirán en Modo: visual)...'
          : 'Uniendo clips 13–15s a 24fps CFR + FLAC 1.0x sin deriva...',
  });

  try {
    const endpoint = isOneClickRun
      ? '/api/montage/run'
      : isPartialSyncOnly
        ? '/api/flow-video-retime-batch'
        : '/api/flow-video-merge';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: originProjectId,
        selectedWavFileName: proj.masterWavFileName,
        ...(allowMissingScenes ? { allowMissingScenes: true } : {}),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'Error al ensamblar el Video Base.');
    if (Array.isArray(data.projects)) state.projects = data.projects;

    if (state.activeProjectId === originProjectId) {
      const updated = getActiveProject();
      if (!isPartialSyncOnly) delete state.monitorSelectionByProject[originProjectId];
      renderUnifiedProductionSection(updated);
      syncStageDisclosure(updated);
      refreshFabricaStatus(false);
      updateTopbarAndFlowStepper();
      if (isPartialSyncOnly) {
        showToast(
          mergeFeedback,
          `✓ ${data.syncedCount ?? pendingSyncScenes.length} escenas sincronizadas desde disco. Completa las escenas restantes para unir el Video Base.`,
          'success',
        );
      } else {
        renderStudioMonitor(updated, { autoPlay: true });
        const modeTag = data.streamCopyUsed || data.finalVideo?.streamCopyUsed ? ' · ⚡ Stream-copy' : '';
        showToast(
          mergeFeedback,
          `✓ Video base ensamblado (${data.finalVideo?.durationSec || 60}s${modeTag}). Ya puedes continuar con el Paso 5 (Dirección).`,
          'success',
        );
      }
    }
    setTimeout(() => stopLiveProgressPolling(true), 700);
  } catch (err) {
    stopLiveProgressPolling(true);
    if (isOneClickRun || isPartialSyncOnly) {
      try {
        const refreshRes = await fetch('/api/projects');
        const refreshData = await refreshRes.json();
        if (refreshRes.ok && Array.isArray(refreshData?.projects)) {
          state.projects = refreshData.projects;
        }
      } catch {}
      refreshFabricaStatus(false);
    }
    showToast(mergeFeedback, err.message || 'Error al unir el video base.', 'error');
  } finally {
    mergeRenderBtn.textContent = origText;
    renderUnifiedProductionSection(getActiveProject());
    updateTopbarAndFlowStepper();
  }
});

// ============================================================================
// MOTOR DE PROGRESO HTTP EN TIEMPO REAL
// ============================================================================
let progressPollTimer = null;
let elapsedTickTimer = null;
let progressStartMs = 0;
let currentProgressMode = 'blueprint';
let currentBatchText = '';
let currentActiveSceneSlot = null;

const STEP_LABELS_BY_MODE = {
  blueprint: ['1. Bloques ≤ 11s', '2. Síntesis Voz 1.0x', '3. WAVs + reloj', '4. JSON Flow'],
  transcribe: ['1. Extraer Audio', '2. Transcribir IA', '3. Guion Listo'],
  retime: ['1. Audio 16k', '2. Fonética wav2vec2', '3. Curva Lip-Sync', '4. CFR 24fps'],
  montage: ['1. Audio 16k', '2. Fonética wav2vec2', '3. Codificar CFR', '4. Unir Base'],
  merge: ['1. Preparar Tomas', '2. Unir Video Base', '3. Video Base'],
};

function setGlobalHeaderActivity(label, pct = null, textOverride = null) {
  if (!globalActivityPill) return;
  globalActivityPill.hidden = false;
  if (globalActivityLabel && label) globalActivityLabel.textContent = label;
  if (globalActivityPct) {
    globalActivityPct.textContent =
      textOverride !== null
        ? textOverride
        : pct !== null && pct !== undefined
          ? `${Math.round(pct)}%`
          : '';
  }
}

function hideGlobalHeaderActivity() {
  if (globalActivityPill) globalActivityPill.hidden = true;
}

function renderStepPills(containerEl, mode, activeStep) {
  if (!containerEl) return;
  const labels = STEP_LABELS_BY_MODE[mode] || STEP_LABELS_BY_MODE.blueprint;
  containerEl.innerHTML = labels
    .map((lbl, idx) => {
      const sNum = idx + 1;
      const isDone = sNum < activeStep;
      const isAct = sNum === activeStep;
      const cls = isDone ? 'p-step is-done' : isAct ? 'p-step is-active' : 'p-step';
      const prefix = isDone ? '✓ ' : isAct ? '● ' : '';
      return `<span class="${cls}" data-pstep="${sNum}">${prefix}${escapeHtml(lbl)}</span>`;
    })
    .join('');
}

function updateProgressUi({
  mode = currentProgressMode,
  step = 1,
  progress = 8,
  title = 'Procesando...',
  detail = '',
  batchText = currentBatchText,
  activeSceneSlot = currentActiveSceneSlot,
}) {
  const pct = Math.max(2, Math.min(100, Math.round(progress)));
  setGlobalHeaderActivity(title, pct);

  if (bpProgressBox) bpProgressBox.hidden = false;
  if (bpProgressTitle) bpProgressTitle.textContent = title;
  if (bpProgressPct) bpProgressPct.textContent = `${pct}%`;
  if (bpProgressBar) bpProgressBar.value = pct;
  if (bpProgressDetail && detail) bpProgressDetail.textContent = detail;
  if (retimeProgressBatch) {
    retimeProgressBatch.hidden = !batchText;
    retimeProgressBatch.textContent = batchText || '';
  }
  renderStepPills(bpProgressSteps, mode, step);

  if (mode === 'retime' && activeSceneSlot && activeSceneSlot !== 'auto') {
    setSceneSlotProcessing(activeSceneSlot, pct < 100, `${title} (${pct}%)`);
  }
}

function startLiveProgressPolling(opts = {}) {
  const mode = opts.mode || 'blueprint';
  const initialTitle = opts.initialTitle || 'Procesando en el proyecto...';
  const initialDetail = opts.initialDetail || 'Ejecutando tarea...';

  stopLiveProgressPolling(false);
  currentProgressMode = mode;
  currentBatchText = opts.batchText || '';
  currentActiveSceneSlot = opts.activeSceneSlot || null;
  progressStartMs = Date.now();

  if (bpProgressElapsed) bpProgressElapsed.textContent = '00:00s';

  updateProgressUi({
    mode,
    step: 1,
    progress: 6,
    title: initialTitle,
    detail: initialDetail,
    batchText: currentBatchText,
    activeSceneSlot: currentActiveSceneSlot,
  });

  elapsedTickTimer = setInterval(() => {
    if (bpProgressElapsed) {
      bpProgressElapsed.textContent = formatElapsedSec(Date.now() - progressStartMs);
    }
  }, 400);

  progressPollTimer = setInterval(async () => {
    try {
      const res = await fetch('/api/job-status');
      if (!res.ok) return;
      const st = await res.json();
      if (st && (st.active || st.progress > 0)) {
        let slotToHighlight = currentActiveSceneSlot;
        if ((!slotToHighlight || slotToHighlight === 'auto') && st.title) {
          const m = String(st.title).match(/Escena\s+(\d+)/i);
          if (m) slotToHighlight = m[1];
        }
        updateProgressUi({
          mode: currentProgressMode,
          step: st.step || 1,
          progress: st.progress || 10,
          title: st.title || initialTitle,
          detail: st.detail || initialDetail,
          batchText: currentBatchText,
          activeSceneSlot: slotToHighlight,
        });
      }
    } catch {
      // ignore poll error
    }
  }, 400);
}

function stopLiveProgressPolling(hide = true) {
  if (progressPollTimer) {
    clearInterval(progressPollTimer);
    progressPollTimer = null;
  }
  if (elapsedTickTimer) {
    clearInterval(elapsedTickTimer);
    elapsedTickTimer = null;
  }
  if (hide) {
    hideGlobalHeaderActivity();
    if (bpProgressBox) bpProgressBox.hidden = true;
    setSceneSlotProcessing(null, false);
  }
}

// ============================================================================
// GESTIÓN DE VOCES CLONADAS Y CONFIGURACIÓN
// ============================================================================
const REGISTER_LABELS = {
  normal: 'Voz Ciro — Normal',
  susurrando: 'Voz Ciro — Susurrando',
  triste: 'Voz Ciro — Triste',
  alegre: 'Voz Ciro — Alegre',
  riendo: 'Voz Ciro — Riendo',
  gritando: 'Voz Ciro — Gritando',
};

function getCombinedVoices() {
  const map = new Map();
  for (const v of state.localVoices) {
    if (v?.id) map.set(v.id, {
      id: v.id, name: v.display_name || v.name || v.id, local: true,
      registerKey: v.registerKey || v.register_key,
    });
  }
  for (const r of state.remoteVoices) {
    const id = r?.id || r?.key || r?.name;
    if (!id) continue;
    if (map.has(id)) map.get(id).remote = true;
    else map.set(id, { id, name: r.display_name || r.displayName || id, remote: true });
  }
  return Array.from(map.values());
}

function renderVoiceCards() {
  const voices = getCombinedVoices();
  const selectorVoices = [{ id: 'auto', name: '✨ Emoción por escena', registerKey: 'auto' }, ...voices];
  const currentVal = activeVoiceSelect?.value || 'auto';

  if (activeVoiceSelect) {
    activeVoiceSelect.innerHTML = selectorVoices
      .map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.name)} (${escapeHtml(v.id)})</option>`)
      .join('');
    activeVoiceSelect.value = selectorVoices.some((v) => v.id === currentVal) ? currentVal : 'auto';
  }

  const selectedId = activeVoiceSelect?.value || 'auto';

  if (voiceSelectorCards) {
    voiceSelectorCards.innerHTML = selectorVoices
      .map((v) => {
        const isSel = v.id === selectedId;
        return `
          <button
            type="button"
            class="voice-pill-card${isSel ? ' is-selected' : ''}"
            role="radio"
            aria-checked="${isSel ? 'true' : 'false'}"
            data-voice-pick="${escapeHtml(v.id)}"
          >
            <span class="voice-dot" aria-hidden="true"></span>
            <span>${escapeHtml(v.name)}</span>
          </button>
        `;
      })
      .join('');

    voiceSelectorCards.querySelectorAll('[data-voice-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vid = btn.getAttribute('data-voice-pick');
        if (!vid || !activeVoiceSelect) return;
        activeVoiceSelect.value = vid;
        renderVoiceCards();
        const proj = getActiveProject();
        if (proj) {
          proj.localDirty = proj.localDirty || proj.voiceId !== vid;
          proj.voiceId = vid;
          renderUnifiedProductionSection(proj);
          renderFabricaPanels();
          updateTopbarAndFlowStepper();
          state.dirtyScriptProjectId = proj.id;
          flushPendingProjectSave();
        }
      });
    });
  }

  renderVoiceSettings(voices);
}

function renderVoiceSettings(voices = getCombinedVoices()) {
  const apis = state.settingsOverview?.apis;
  const locals = voices.filter(v => v.local);
  const registers = new Set(locals.map(v => v.registerKey).filter(key => Object.hasOwn(REGISTER_LABELS, key)));
  const checked = state.voiceCheck?.ok;
  const missing = checked && locals.some(v => !v.remote);
  const editing = manageVoicesBtn.getAttribute('aria-expanded') === 'true';
  const noKey = apis?.geminiConfigured === false;
  const apiFailed = apis?.geminiCheck?.verified === false;
  const issue = noKey || apiFailed || checked === false || missing || !locals.length;
  let detail = `${registers.size} de ${Object.keys(REGISTER_LABELS).length} tonos guardados.`;
  if (registers.size < Object.keys(REGISTER_LABELS).length) detail += ' Los demás son opcionales.';
  let status = 'Configurada';
  if (noKey || apiFailed) {
    status = noKey ? 'Falta Gemini' : 'Revisar Gemini';
    detail = 'Revisa Gemini en «APIs y Conexiones» para usar la voz de Ciro.';
  } else if (checked === false) {
    status = 'Sin verificar';
    detail = 'No se pudo consultar la lista de voces de Gemini.';
  } else if (!locals.length) {
    status = voices.length ? 'Solo en Gemini' : 'Sin registros';
    detail = 'No hay tonos de Ciro registrados en este equipo.';
  } else if (missing) {
    status = 'Revisar tonos';
    detail = 'Gemini no devolvió todos los tonos guardados en este equipo.';
  } else if (checked) {
    status = 'Verificada';
    detail = `Última verificación en Gemini · ${settingsDate(state.voiceCheck.at)}`;
  }
  if (syncVoicesBtn.disabled) renderSettingsStatus('voices', 'Verificando…');
  else if (typeof apis?.geminiConfigured !== 'boolean') renderSettingsStatus('voices', 'Sin verificar', 'is-warn');
  else renderSettingsStatus('voices', status, issue ? 'is-warn' : 'is-ok');
  document.getElementById('settings-voices-meta').textContent = detail;
  syncVoicesBtn.hidden = noKey;
  syncVoicesBtn.textContent = checked ? 'Verificar de nuevo' : 'Verificar en Gemini';
  manageVoicesBtn.textContent = editing ? 'Cerrar gestión' : 'Agregar voz';
  cloneForm.hidden = !editing;
  voicesManagerList.hidden = !voices.length;
  voicesManagerList.innerHTML = voices.map(v => {
    const absent = checked && !v.remote;
    const label = absent ? 'No aparece en Gemini' : !v.local ? 'Solo en Gemini' : checked ? 'Verificada' : 'Guardada';
    return `<li class="compact-list-item">
        <div class="settings-row-info"><strong>${escapeHtml(v.name)}</strong>
          ${editing ? `<span class="meta-text">${escapeHtml(v.id)}</span>` : ''}
        </div>
        <span class="settings-check ${absent ? 'is-warn' : 'is-ok'}">${label}</span>
        ${editing ? `<button type="button" class="btn btn-secondary btn-xs" data-del-voice="${escapeHtml(v.id)}">Eliminar</button>` : ''}
      </li>`;
  }).join('');
  const consent = document.getElementById('settings-consent-status');
  consent.textContent = state.hasSavedConsent ? 'Guardado' : 'Sin archivo guardado';
  consent.className = state.hasSavedConsent ? 'settings-check is-ok' : 'settings-check';
  if (!state.consentWavBase64) {
    consentBadge.textContent = 'Requerido';
    consentBadge.className = 'meta-tag';
    consentFileMeta.textContent = 'Graba la frase exacta para esta voz';
  }
}

manageVoicesBtn.addEventListener('click', () => {
  manageVoicesBtn.setAttribute('aria-expanded', String(manageVoicesBtn.getAttribute('aria-expanded') !== 'true'));
  renderVoiceSettings();
  if (!cloneForm.hidden) cloneForm.scrollIntoView({ block: 'start' });
});

voicesManagerList.addEventListener('click', async (event) => {
  const btn = event.target.closest('[data-del-voice]');
  const vid = btn?.getAttribute('data-del-voice');
  const voice = getCombinedVoices().find(v => v.id === vid);
  if (!voice || !window.confirm(`¿Eliminar «${voice.name}» del estudio y de Gemini?`)) return;
  btn.disabled = true;
  try {
    const res = await fetch('/api/voices/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voiceId: vid }),
    });
    const data = await res.json();
    if (!res.ok || !Array.isArray(data.localVoices)) throw new Error('No se pudo eliminar el tono.');
    state.localVoices = data.localVoices;
    state.remoteVoices = state.remoteVoices.filter(v => (v.id || v.key || v.name) !== vid);
    state.voiceCheck = null;
    renderVoiceCards();
  } catch (err) {
    showToast(voiceSettingsFeedback, err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

voiceRegisterKeySelect?.addEventListener('change', () => {
  const rk = voiceRegisterKeySelect.value;
  if (voiceDisplayNameInput) {
    voiceDisplayNameInput.value = REGISTER_LABELS[rk] || '';
  }
});

// ============================================================================
// TEMA CLARO / OSCURO (SOL · LUNA + 3 ESTADOS EN CONFIGURACIÓN)
// ============================================================================
const THEME_STORAGE_KEY = 'color-scheme';
const themeMetaEl = typeof document !== 'undefined' ? document.querySelector?.('meta[name="color-scheme"]') : null;
const systemDarkMediaQuery =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

function readStoredThemePreference() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch {
    return null;
  }
}

function getSystemColorScheme() {
  return systemDarkMediaQuery?.matches ? 'dark' : 'light';
}

function applyThemeMeta(storedPref) {
  if (themeMetaEl) {
    themeMetaEl.content = storedPref === 'light' || storedPref === 'dark' ? storedPref : 'light dark';
  }
}

function syncThemeControlsUi() {
  const stored = readStoredThemePreference();
  const mode = stored || 'system';
  const sysLbl = getSystemColorScheme() === 'dark' ? 'oscuro' : 'claro';
  const radios = settingsThemeRadios?.querySelectorAll?.('input[name="studio-theme-pref"]') || [];
  radios.forEach((input) => {
    input.checked = input.value === mode;
  });
  renderSettingsStatus('appearance', 'Aplicada', 'is-ok');
  if (settingsThemeResolvedNote) {
    settingsThemeResolvedNote.textContent =
      mode === 'system'
        ? `Sigue el sistema operativo (actualmente ${sysLbl})`
        : mode === 'dark'
          ? 'Tema oscuro fijo'
          : 'Tema claro fijo';
  }
}

function setExplicitThemePreference(mode) {
  const next = mode === 'light' || mode === 'dark' ? mode : null;
  try {
    if (typeof localStorage !== 'undefined') {
      if (next) localStorage.setItem(THEME_STORAGE_KEY, next);
      else localStorage.removeItem(THEME_STORAGE_KEY);
    }
  } catch {}
  applyThemeMeta(next);
  syncThemeControlsUi();
}

function toggleQuickTheme() {
  const stored = readStoredThemePreference();
  const sys = getSystemColorScheme();
  const rendered = stored || sys;
  const target = rendered === 'dark' ? 'light' : 'dark';
  // Dos estados en barra superior: volver al esquema del OS remueve la preferencia guardada
  if (target === sys) {
    setExplicitThemePreference('system');
  } else {
    setExplicitThemePreference(target);
  }
}

document.querySelectorAll?.('[data-theme-toggle]')?.forEach?.((btn) => {
  btn.addEventListener('click', toggleQuickTheme);
});

settingsThemeRadios?.addEventListener?.('change', (event) => {
  const input = event.target?.closest?.('input[name="studio-theme-pref"]');
  if (input) setExplicitThemePreference(input.value);
});

systemDarkMediaQuery?.addEventListener?.('change', () => {
  syncThemeControlsUi();
});

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key === THEME_STORAGE_KEY) {
      applyThemeMeta(readStoredThemePreference());
      syncThemeControlsUi();
    } else if (event.key === 'fabrica_workspace_view_mode') {
      syncDefaultViewControlUi();
    }
  });
}

// ============================================================================
// CONFIGURACIÓN CENTRALIZADA (ESTILO ANTIGRAVITY · 5 CATEGORÍAS)
// ============================================================================
const SETTINGS_SECTIONS = ['appearance', 'apis', 'flow', 'tiktok', 'voices', 'system'];

function renderSettingsStatus(section, text, tone = '') {
  const badge = document.getElementById(`settings-${section}-status`);
  badge.textContent = text;
  badge.className = `meta-tag settings-status ${tone}`;
  renderSettingsDot(section, text, tone);
}

function renderSettingsDot(section, text, tone) {
  const dot = document.getElementById(`settings-${section}-dot`);
  dot.hidden = !tone;
  dot.className = `settings-dot ${tone}`;
  dot.title = text;
}

function settingsDate(iso) {
  return new Date(iso).toLocaleString('es-PE', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

const apiControls = [
  { key: 'gemini', status: settingsGeminiStatus, input: apiKeyInput, save: settingsGeminiSaveBtn,
    toggle: toggleKeyBtn, url: '/api/fabrica/settings/gemini-key' },
  { key: 'youtube', status: editorialYtKeyStatus, input: editorialYtKeyInput, save: editorialYtKeySaveBtn,
    toggle: document.getElementById('toggle-youtube-key-btn'), url: '/api/fabrica/editorial/youtube-key' },
].map(api => ({
  ...api,
  form: document.getElementById(`${api.key}-key-form`),
  edit: document.getElementById(`${api.key}-edit`),
  verify: document.getElementById(`${api.key}-verify`),
  cancel: document.getElementById(`${api.key}-cancel`),
  checked: document.getElementById(`${api.key}-checked`),
  feedback: document.getElementById(`${api.key}-feedback`),
}));

function renderApiSettings(apis) {
  if (typeof apis.geminiConfigured !== 'boolean') {
    renderSettingsStatus('apis', 'Sin datos', 'is-warn');
  } else if (!apis.geminiConfigured) {
    renderSettingsStatus('apis', 'Falta Gemini', 'is-warn');
  } else if (apis.geminiCheck?.verified === false || (apis.youtubeConfigured && apis.youtubeCheck?.verified === false)) {
    renderSettingsStatus('apis', 'Revisar conexión', 'is-warn');
  } else {
    const bothVerified = apis.geminiCheck?.verified && apis.youtubeCheck?.verified;
    const label = apis.youtubeConfigured ? (bothVerified ? 'Verificadas' : 'Configuradas') : 'Gemini configurada';
    renderSettingsStatus('apis', label, 'is-ok');
  }
  for (const api of apiControls) {
    const configured = apis[api.key + 'Configured'];
    const check = configured && apis[api.key + 'Check'];
    const editing = api.edit.getAttribute('aria-expanded') === 'true';
    const failed = check?.verified === false;
    let label = configured ? 'Configurada' : api.key === 'youtube' ? 'Opcional' : 'Sin configurar';
    if (configured == null) label = 'Sin datos';
    if (check?.verified) label = 'Verificada';
    if (failed) label = 'Sin verificar';
    const tone = failed || configured == null ? 'is-warn' : configured ? 'is-ok' : api.key === 'youtube' ? '' : 'is-warn';
    api.status.textContent = api.verify.disabled ? 'Verificando…' : label;
    api.status.className = 'meta-tag settings-status ' + (api.verify.disabled ? '' : tone);
    api.checked.hidden = !check?.checkedAt;
    api.checked.textContent = check?.checkedAt ? `${failed ? 'Último intento' : 'Verificada el'} ${settingsDate(check.checkedAt)}` : '';
    api.verify.hidden = !configured || editing;
    api.verify.textContent = failed ? 'Reintentar' : check?.verified ? 'Verificar de nuevo' : 'Verificar';
    api.edit.hidden = editing || configured == null;
    api.edit.textContent = configured ? 'Cambiar clave' : 'Añadir clave';
    api.edit.className = 'btn btn-xs ' + (!configured && api.key === 'gemini' ? 'btn-primary' : 'btn-secondary');
    api.form.hidden = !editing;
  }
}

function editApiKey(api, open) {
  api.input.value = '';
  api.input.type = 'password';
  api.toggle.textContent = 'Mostrar';
  api.toggle.setAttribute('aria-pressed', 'false');
  api.edit.setAttribute('aria-expanded', String(open));
  api.feedback.hidden = true;
  renderApiSettings(state.settingsOverview?.apis || {});
  (open ? api.input : api.edit).focus?.();
}

async function checkApiKey(api, save) {
  if (api.verify.disabled) return;
  const apiKey = save ? api.input.value.trim() : '';
  if (save && !apiKey) return showToast(api.feedback, 'Escribe una clave para verificarla.', 'error');
  const controls = [api.verify, api.save, api.edit, api.cancel, api.input, api.toggle];
  controls.forEach(el => { el.disabled = true; });
  api.feedback.hidden = true;
  renderApiSettings(state.settingsOverview.apis);
  let result;
  try {
    const res = await fetch(save ? api.url : `/api/fabrica/settings/${api.key}/verify`, {
      method: save ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(save ? { apiKey, verify: true } : {}),
    });
    result = await res.json();
    if (!res.ok || result.verified !== true) throw new Error(result.error?.message || 'No se pudo comprobar la conexión.');
    const apis = state.settingsOverview.apis;
    apis[api.key + 'Configured'] = true;
    apis[api.key + 'Check'] = { verified: true, checkedAt: result.checkedAt };
    if (save) {
      editApiKey(api, false);
      showToast(api.feedback, 'Clave verificada y guardada.', 'success');
      if (api.key === 'youtube') loadEditorialRadar({ refresh: true }).catch(() => {});
      else {
        state.remoteVoices = [];
        state.voiceCheck = null;
        voiceSettingsFeedback.hidden = true;
        renderVoiceCards();
      }
    }
  } catch (err) {
    // A failed replacement does not invalidate the current key.
    if (!save) state.settingsOverview.apis[api.key + 'Check'] = { verified: false, checkedAt: result?.checkedAt };
    showToast(api.feedback, err.message, 'error');
  } finally {
    controls.forEach(el => { el.disabled = false; });
    renderApiSettings(state.settingsOverview.apis);
    renderVoiceSettings();
  }
}

for (const api of apiControls) {
  api.edit.addEventListener('click', () => editApiKey(api, true));
  api.cancel.addEventListener('click', () => editApiKey(api, false));
  api.verify.addEventListener('click', () => checkApiKey(api, false));
  api.form.addEventListener('submit', event => {
    event.preventDefault();
    return checkApiKey(api, true);
  });
  api.toggle.addEventListener('click', () => {
    const reveal = api.input.type === 'password';
    api.input.type = reveal ? 'text' : 'password';
    api.toggle.textContent = reveal ? 'Ocultar' : 'Mostrar';
    api.toggle.setAttribute('aria-pressed', String(reveal));
  });
}

function renderStorageSettings({ paths = {}, pathStatus = {}, temporaryFiles }) {
  const rows = [
    ['Proyectos', 'projectsRoot'], ['Biblioteca', 'libraryRoot'], ['Datos del estudio', 'studioData'],
    ['Voces', 'voiceRoot'], ['Perfil de Flow', 'flowProfileDir'],
  ];
  const available = rows.every(([, key]) => pathStatus[key] === 'ready' ||
    (key === 'flowProfileDir' && pathStatus[key] === 'missing'));
  const known = Number.isInteger(temporaryFiles);
  const ready = available && known;
  renderSettingsStatus('system', ready ? 'Disponible' : available ? 'Revisar caché' : 'Revisar rutas', ready ? 'is-ok' : 'is-warn');
  settingsPathsList.innerHTML = rows.map(([label, key]) => {
    const ok = pathStatus[key] === 'ready';
    const optional = key === 'flowProfileDir' && pathStatus[key] === 'missing';
    const note = ok ? 'Disponible' : optional ? 'Opcional' : pathStatus[key] === 'missing' ? 'No existe' : 'Sin acceso';
    return `<dt>${label}<span class="settings-check ${ok ? 'is-ok' : optional ? '' : 'is-warn'}">${note}</span></dt>
      <dd>${escapeHtml(paths[key] || 'Sin datos')}</dd>`;
  }).join('');
  document.getElementById('settings-cache-meta').textContent = !known ? 'No se pudo consultar la caché.' :
    temporaryFiles === 0 ? 'Sin archivos temporales.' : `${temporaryFiles} ${temporaryFiles === 1 ? 'archivo temporal' : 'archivos temporales'}. La limpieza conserva tus proyectos.`;
  clearCacheBtn.hidden = !known || temporaryFiles === 0;
}

function syncDefaultViewControlUi() {
  const saved = readSavedWorkspaceViewMode();
  const radios = settingsDefaultViewRadios?.querySelectorAll?.('input[name="studio-default-view"]') || [];
  radios.forEach((input) => {
    input.checked = input.value === saved;
  });
}

function setSettingsSection(sectionKey = 'appearance') {
  const target = SETTINGS_SECTIONS.includes(sectionKey) ? sectionKey : 'appearance';
  state.activeSettingsSection = target;

  for (const sec of SETTINGS_SECTIONS) {
    const panelById = document.getElementById(`settings-sec-${sec}`);
    if (panelById) panelById.hidden = sec !== target;
  }

  const navBtns = settingsCategoryNav?.querySelectorAll?.('[data-settings-section]') || [];
  navBtns.forEach((btn) => {
    const active = btn.getAttribute('data-settings-section') === target;
    if (active) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute?.('aria-current');
  });

  const panels = homeSettingsView?.querySelectorAll?.('[data-settings-panel]') || [];
  panels.forEach((panel) => {
    panel.hidden = panel.getAttribute('data-settings-panel') !== target;
  });
}

function flowWasVerified(flow) {
  return flow?.sessionStatus === 'ready' &&
    flow.chromeAvailable !== false && flow.profileExists !== false && Number.isFinite(Date.parse(flow.lastVerifiedAt));
}

const flowPauseCodes = {
  actividad: 'FLOW_UNUSUAL_ACTIVITY', frenada: 'FLOW_RATE_LIMITED', servicio: 'FLOW_SERVICE_UNAVAILABLE',
  cuota: 'FLOW_QUOTA_EXHAUSTED', creditos: 'FLOW_CREDITS_EXHAUSTED',
};
const flowPauseLabels = {
  FLOW_UNUSUAL_ACTIVITY: 'Actividad inusual', FLOW_RATE_LIMITED: 'Límite de frecuencia',
  FLOW_SERVICE_UNAVAILABLE: 'Servicio temporalmente no disponible', FLOW_QUOTA_EXHAUSTED: 'Cuota agotada',
  FLOW_DAILY_QUOTA_EXHAUSTED: 'Cuota diaria agotada', FLOW_CREDITS_EXHAUSTED: 'Créditos insuficientes',
};
const flowBrowserNotices = {
  FLOW_BROWSER_CLOSED: 'Chrome se cerró', FLOW_BROWSER_UNAVAILABLE: 'Chrome sin respuesta',
  FLOW_PROFILE_IN_USE: 'Perfil de Chrome en uso', FLOW_LOCK_BUSY: 'Flow en uso',
};

function flowPauseNotice(flow) {
  const pause = flow.cooldown;
  if (!flow.cooldownActive || !pause || pause.reason === 'sesion') return '';
  const reason = flowPauseLabels[flowPauseCodes[pause.reason]] || 'Envíos en pausa';
  const source = pause.source === 'provider' ? 'Plazo indicado por Google' : 'Pausa local de la Fábrica';
  const end = Number.isFinite(Date.parse(pause.until)) ? ' hasta el ' + settingsDate(pause.until) : '';
  return reason + ' · ' + source + end;
}

function selectedFlowAccount() {
  const registry = state.settingsOverview?.flowAccounts;
  return registry?.accounts.find(a => a.id === state.selectedFlowId) ??
    registry?.accounts.find(a => a.id === registry.defaultId);
}

function flowBalanceLabel(balance) {
  if (!Number.isSafeInteger(balance?.remaining) || balance.remaining < 0 || !Number.isFinite(Date.parse(balance.checkedAt))) {
    return 'Saldo sin registrar';
  }
  const { remaining, checkedAt } = balance;
  const when = settingsDate(checkedAt);
  return `<strong>${remaining.toLocaleString('es-PE')} ${remaining === 1 ? 'crédito' : 'créditos'}</strong>
    <time datetime="${escapeHtml(checkedAt)}"><span class="visually-hidden">Última lectura del saldo · </span>${when}</time>`;
}

function renderFlowAccounts() {
  const registry = state.settingsOverview?.flowAccounts;
  const selected = selectedFlowAccount();
  flowManager.hidden = flowAddButton.hidden = !selected;
  if (!selected) {
    state.selectedFlowId = null;
    flowAddButton.setAttribute('aria-expanded', 'false');
    flowAddForm.hidden = true;
    renderFlowSettings(state.settingsOverview?.flow || {});
    return;
  }
  state.selectedFlowId = selected.id;
  flowAccountList.innerHTML = registry.accounts.map(account => {
    const { status, tone, pause } = flowSummary(account.flow, account.errorCode, account.login);
    const primary = account.id === registry.defaultId;
    const role = primary ? 'Predeterminada' : account.backup ? 'Respaldo' : 'Solo pruebas';
    return `<label class="flow-account-option">
      <input type="radio" name="settings-flow-selection" value="${escapeHtml(account.id)}"${account.id === selected.id ? ' checked' : ''}>
      <span class="settings-row-info">
        <span class="settings-row-label">${escapeHtml(account.email)}</span>
        <span class="settings-row-sub"><span class="settings-dot ${tone}"></span>${escapeHtml(status)}${pause ? ' · Envíos en pausa' : ''}</span>
      </span>
      <span class="meta-tag${primary ? ' is-accent' : ''}">${role}</span>
      <span class="flow-account-balance">${flowBalanceLabel(account.flow?.creditBalance)}</span>
    </label>`;
  }).join('');
  renderFlowSelection(selected);
}

function renderFlowSelection(account) {
  const { defaultId, accounts } = state.settingsOverview.flowAccounts;
  document.getElementById('settings-flow-actions').hidden = account.id === defaultId;
  flowRemoveButton.hidden = account.id === 'primary' || account.id === defaultId;
  document.getElementById('settings-flow-test-option').textContent = '--flow-account ' + account.id;
  flowBackupToggle.checked = account.backup;
  renderFlowSettings(account.flow, account.errorCode, account.login);
  if (account.id !== defaultId) {
    const primary = accounts.find(a => a.id === defaultId);
    const { status, tone } = flowSummary(primary.flow, primary.errorCode, primary.login);
    renderSettingsDot('flow', 'Predeterminada · ' + status, tone);
  }
}

function refreshFlowAtExpiry() {
  clearTimeout(state.flowPauseTimer);
  const overview = state.settingsOverview;
  const sessions = overview.flowAccounts?.accounts.map(a => a.flow) ?? [overview.flow];
  const delay = Math.min(...sessions.filter(f => f?.cooldownActive && f.cooldown?.reason !== 'sesion')
    .map(f => Date.parse(f.cooldown?.until) - Date.now()).filter(ms => ms > 0));
  if (!(delay < 2_147_483_000)) return;
  // Read the local snapshot once. Expiry must never trigger a login or a submission.
  const current = () => !homeSettingsView.hidden && !settingsFlowInspectBtn.disabled && state.settingsOverview === overview;
  state.flowPauseTimer = setTimeout(async () => {
    if (!current()) return;
    try {
      const response = await fetch('/api/fabrica/settings/overview', { cache: 'no-store' });
      const updated = response.ok && await response.json();
      if (!current() || !updated?.flow || updated.flow.error) return;
      state.settingsOverview = { ...overview, flow: updated.flow, flowAccounts: updated.flowAccounts };
      renderFlowAccounts();
    } catch {
      // Keep the last timestamp visible while the local studio is unavailable.
    }
  }, delay + 100);
}

function flowSummary(flow = {}, errorCode = null, login = false) {
  const browserIssue = flowBrowserNotices[errorCode];
  const accessError = browserIssue || flowPauseLabels[errorCode] ? null : errorCode;
  const issue = accessError || flow.bindingIssue;
  const verified = flowWasVerified(flow) && (!accessError ||
    ['FLOW_CHARACTER_NOT_BOUND', 'FLOW_COMPOSER_OCCUPIED', 'FLOW_COMPOSER_MISSING'].includes(accessError));
  const pause = flowPauseNotice(flow);
  const wrong = flow.sessionStatus === 'wrong_account';
  const challenge = errorCode === 'FLOW_CHALLENGE_BLOCKED';
  const noChrome = flow.chromeAvailable === false;
  const missingEditor = issue === 'FLOW_COMPOSER_MISSING';
  const missingCiro = issue === 'FLOW_CHARACTER_NOT_BOUND' && !flow.characterCiroVerified;
  const editor = verified && flow.editorVerified && !missingEditor;
  const character = editor && flow.characterCiroVerified;
  const bound = character && flow.bindingVerified && !issue;
  const needsLogin = wrong || challenge || flow.profileExists === false || (login && browserIssue && !verified) ||
    ['expired', 'uninitialized'].includes(flow.sessionStatus) ||
    ['FLOW_AUTH_REQUIRED', 'FLOW_LOGIN_TIMEOUT'].includes(errorCode);

  let status = 'Sin verificar';
  let detail = 'Comprueba el acceso a Flow sin generar videos.';
  if (flow.error) {
    status = 'Configuración no disponible';
    detail = flow.error;
  } else if (noChrome) {
    status = 'Chrome no disponible';
    detail = 'La Fábrica necesita Google Chrome para acceder a Flow.';
  } else if (browserIssue && !needsLogin) {
    status = browserIssue;
    detail = 'Vuelve a verificar en unos instantes.' + (verified ? ' Última verificación · ' + settingsDate(flow.lastVerifiedAt) : '');
  } else if (verified && !missingEditor && !missingCiro) {
    // The settings overview reports the last successful check, not a live Google session.
    status = flow.liveVerified === true ? 'Conectado' : 'Configurado';
    const when = settingsDate(flow.lastVerifiedAt);
    detail = `Última verificación de conexión · ${when}`;
  } else if (needsLogin) {
    status = wrong ? 'Cuenta distinta' : challenge ? 'Verificación de Google' :
      flow.sessionStatus === 'expired' ? 'Sesión cerrada' : 'Sin sesión';
    detail = challenge ? 'Completa la verificación en Chrome.' : 'Inicia sesión con la cuenta indicada para usar Flow.';
  } else if (missingEditor || missingCiro) {
    status = missingEditor ? 'Editor no disponible' : 'Personaje no encontrado';
    detail = missingEditor ? 'El editor no terminó de cargar. Vuelve a verificar la sesión.' :
      'Revisa que el proyecto de Flow incluya a @personaje_ciro.';
  }

  const configReady = editor && flow.configurationVerified && !flow.configurationIssue;
  const configProblem = editor && Boolean(flow.configurationIssue);
  if (character && !bound) detail += ' · Selección de Ciro pendiente.';
  else if (editor && !configReady) detail += configProblem ? ' · Revisa los ajustes de generación.' : ' · Ajustes pendientes.';
  const blocked = flow.error || noChrome || needsLogin || missingEditor || missingCiro;
  const available = !pause && !browserIssue && flow.prepared && bound && configReady;
  const tone = blocked ? 'is-error' : available ? 'is-ok' : 'is-warn';
  return {status, detail, tone, configReady, configProblem, verified, wrong, editor, character,
    bound, missingEditor, missingCiro, issue, noChrome, needsLogin, challenge, pause};
}

function renderFlowSettings(flow = {}, errorCode = null, login = false) {
  if (!settingsFlowStatus || settingsFlowInspectBtn.disabled) return;
  const {status, detail, tone, configReady, configProblem, verified, wrong, editor, character,
    bound, missingEditor, missingCiro, issue, noChrome, needsLogin, challenge, pause} = flowSummary(flow, errorCode, login);
  const target = 'Video · Ingredientes · Omni 1.2 Flash · 9:16 · 720p · ×1';
  settingsFlowConfig.textContent = configReady ? 'Verificados' : configProblem ? 'Revisar' : 'Pendientes';
  settingsFlowConfig.className = 'settings-check' + (configReady ? ' is-ok' : configProblem ? ' is-warn' : '');
  const actual = flow.configuration;
  const observed = actual && [actual.model, actual.aspectRatio, actual.resolution,
    actual.outputs && '×' + actual.outputs].filter(Boolean).join(' · ');
  settingsFlowConfigDetail.textContent = configReady ? target : configProblem
    ? (observed ? 'Actuales · ' + observed + '. ' : 'No se pudo confirmar el panel. ') + 'Se requiere ' + target + '.'
    : 'Verifica la sesión para consultar los ajustes sin generar un video.';
  renderSettingsStatus('flow', status, tone);
  settingsFlowMeta.textContent = detail;
  settingsFlowEmail.textContent = flow.expectedEmail || flow.verifiedEmail || 'Sin cuenta configurada';
  settingsFlowInspectBtn.hidden = Boolean(flow.error) || noChrome || needsLogin;
  settingsFlowLoginBtn.hidden = Boolean(flow.error) || noChrome || !needsLogin;
  settingsFlowLoginBtn.textContent = wrong ? 'Cambiar cuenta' : challenge ? 'Abrir Chrome' : 'Iniciar sesión';

  for (const [el, ok, success, problem] of [
    [settingsFlowAccount, verified, 'Verificada', wrong && 'Cuenta distinta'],
    [settingsFlowEditor, editor, 'Disponible', missingEditor && 'No disponible'],
    [settingsFlowCiro, character, 'Disponible', missingCiro && 'No encontrado'],
    [settingsFlowBinding, bound, 'Vinculado', character && issue && 'Revisar'],
  ]) {
    el.textContent = ok ? success : problem || 'Pendiente';
    el.className = ok ? 'settings-check is-ok' : problem ? 'settings-check is-warn' : 'settings-check';
  }
  settingsFlowBindingDetail.textContent = bound
    ? 'Selección comprobada · ' + settingsDate(flow.bindingCheckedAt || flow.lastVerifiedAt)
    : issue === 'FLOW_COMPOSER_OCCUPIED' ? 'Hay un borrador en Flow. Deja el editor vacío y vuelve a verificar.'
    : character && issue ? 'Ciro está disponible, pero Flow no confirmó la selección. Vuelve a verificar.'
    : 'Comprueba que el editor pueda usar el personaje sin generar un video.';

  settingsFlowPause.hidden = !pause && !flow.calmActive;
  settingsFlowCooldown.textContent = pause || (flow.calmActive ? 'Mayor separación entre envíos' : '');
  refreshFlowAtExpiry();
}

function renderDefaultStyle(options) {
  const styles = (options?.styles || []).filter(style => style.status === 'approved');
  settingsDefaultStyle.innerHTML = styles.map(({ id, name, hasThumbnail }) => {
    const selected = id === options.defaultStyle;
    const [title, detail] = name.split(' · ', 2);
    const key = encodeURIComponent(id);
    const preview = hasThumbnail
      ? ``
      : `<video muted playsinline preload="metadata" aria-hidden="true" src="/api/fabrica/visual-styles/${key}/preview.mp4#t=0.5"></video>`;
    return `<label class="style-choice">
      <input type="radio" name="default-video-style" value="${escapeHtml(id)}"${selected ? ' checked' : ''}>
      ${preview}
      <span class="style-choice-name">${escapeHtml(title)}</span>
      ${detail ? `<span class="settings-row-sub">${escapeHtml(detail)}</span>` : ''}
    </label>`;
  }).join('');
  document.getElementById('settings-style-group').disabled = !styles.length;
  settingsStyleFeedback.textContent = !options ? 'No se pudo leer el catálogo de estilos.' :
    !styles.length ? 'Aún no hay estilos disponibles.' : '';
}

settingsDefaultStyle.addEventListener('change', async (event) => {
  const styleId = event.target.value;
  if (!styleId || styleId === state.settingsOverview.visualStyles.defaultStyle) return;
  document.getElementById('settings-style-group').disabled = true;
  settingsStyleFeedback.textContent = 'Guardando…';
  try {
    await activateVisualStyleAsDefault(styleId);
    settingsStyleFeedback.textContent = 'Guardado para los próximos videos.';
  } catch (error) {
    renderDefaultStyle(state.settingsOverview.visualStyles);
    settingsStyleFeedback.textContent = error.message;
  } finally {
    document.getElementById('settings-style-group').disabled = false;
    settingsDefaultStyle.querySelector('input:checked')?.focus?.({ preventScroll: true });
  }
});

const tikTokList = document.getElementById('settings-tiktok-accounts');
const tikTokAdd = document.getElementById('settings-tiktok-add');
const tikTokFeedback = document.getElementById('settings-tiktok-feedback');
let tikTokBusy = false;

function renderTikTokAccounts(registry = {}) {
  const {accounts = [], defaultId, chromeAvailable, unavailable} = registry;
  const primary = accounts.find(item => item.id === defaultId);
  const count = accounts.filter(item => item.connected).length;
  const label = unavailable ? 'No disponible' : count ? count + (count === 1 ? ' conectada' : ' conectadas') :
    accounts.length ? 'Por verificar' : 'Sin conectar';
  renderSettingsStatus('tiktok', label, count ? 'is-ok' : accounts.length ? 'is-warn' : '');
  tikTokAdd.disabled = tikTokBusy || !!unavailable || chromeAvailable === false;
  document.getElementById('settings-tiktok-detail').textContent = unavailable ? 'Revisa el registro local de TikTok.' :
    chromeAvailable === false ? 'Necesitas Google Chrome para conectar tus cuentas.' :
    !accounts.length ? 'Inicia sesión en la ventana de Chrome y vuelve aquí para verificar tu cuenta.' :
    primary?.connected ? 'Si no indicas otra cuenta en el chat, se usará ' + primary.handle + '.' :
    primary ? 'Verifica la cuenta predeterminada o elige otra.' : 'Elige una cuenta predeterminada para tus pedidos por chat.';
  tikTokList.innerHTML = accounts.map((item, index) => {
    const pending = !item.connected;
    const selected = item.id === defaultId;
    const name = item.handle || 'Sesión ' + (index + 1);
    const button = (action, text, disabled = false) =>
      '<button type="button" class="btn btn-secondary btn-xs" data-tt-action="' + action +
      '" data-tt-id="' + escapeHtml(item.id) + '" ' + (tikTokBusy || disabled ? 'disabled' : '') +
      ' aria-label="' + escapeHtml(text + ' · ' + name) + '">' + text + '</button>';
    return '<div class="settings-row settings-row-stack"><div class="settings-row-info">' +
      '<div class="settings-heading"><span class="settings-row-label">' + escapeHtml(name) + '</span>' +
      (selected ? '<span class="meta-tag settings-status is-ok">Predeterminada</span>' : '') + '</div>' +
      '<span class="settings-row-sub">' + (pending ? 'Completa el inicio de sesión y pulsa Verificar.' :
        'Verificada · ' + escapeHtml(settingsDate(item.verifiedAt))) + '</span></div>' +
      '<div class="settings-actions">' +
      (pending ? button('login', 'Abrir TikTok', chromeAvailable === false) : '') +
      button('verify', 'Verificar', chromeAvailable === false) +
      (!selected && !pending ? button('default', 'Usar por defecto') : '') +
      button('disconnect', 'Desconectar') + '</div></div>';
  }).join('');
}

async function changeTikTok(action, id) {
  if (tikTokBusy) return;
  tikTokBusy = true;
  renderTikTokAccounts(state.settingsOverview?.tiktok);
  tikTokFeedback.hidden = false;
  tikTokFeedback.textContent = {login:'Abriendo Chrome…', verify:'Verificando en TikTok Studio…',
    default:'Guardando…', disconnect:'Desconectando…'}[action];
  try {
    const res = await fetch('/api/fabrica/tiktok/' + action, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({id}),
    });
    const data = await res.json();
    if (!res.ok || !data.tiktok) throw new Error(data.error?.message || 'No se pudo actualizar TikTok.');
    state.settingsOverview = {...state.settingsOverview, tiktok:data.tiktok};
    tikTokFeedback.textContent = {login:'Inicia sesión en Chrome y vuelve para verificar la cuenta.',
      verify:'Cuenta verificada.', default:'Cuenta predeterminada actualizada.', disconnect:'Sesión local eliminada.'}[action];
  } catch (error) {
    tikTokFeedback.textContent = error.message;
    try {
      const res = await fetch('/api/fabrica/tiktok/status');
      if (res.ok) state.settingsOverview = {...state.settingsOverview, tiktok:(await res.json()).tiktok};
    } catch {}
  } finally {
    tikTokBusy = false;
    renderTikTokAccounts(state.settingsOverview?.tiktok);
  }
}

tikTokAdd?.addEventListener('click', () => changeTikTok('login'));
tikTokList?.addEventListener('click', event => {
  const button = event.target.closest('[data-tt-action]');
  if (!button || button.disabled) return;
  const {ttId:id, ttAction:action} = button.dataset;
  const account = state.settingsOverview?.tiktok?.accounts.find(a => a.id === id);
  if (!account) return;
  if (action !== 'disconnect') return changeTikTok(action, id);
  openConfirmDeleteDialog({
    title:'Desconectar TikTok', message:'¿Quitar ' + (account.handle || 'esta sesión') + ' de la Fábrica?',
    scope:'Se cerrará su ventana y se borrará solo su perfil local de Chrome. Tu cuenta y tus videos se conservarán.',
    confirmLabel:'Desconectar', onConfirm:() => changeTikTok('disconnect', id),
  });
});

const reasoningSelect = document.getElementById('settings-reasoning');
const reasoningFeedback = document.getElementById('settings-reasoning-feedback');

async function saveReasoningEffort() {
  const effort = reasoningSelect.value;
  reasoningSelect.disabled = true;
  reasoningFeedback.textContent = 'Guardando…';
  try {
    const response = await fetch('/api/fabrica/settings/reasoning', {
      method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({effort}),
    });
    const result = await response.json();
    if (!response.ok || result.effort !== effort) throw new Error();
    state.settingsOverview.reasoningEffort = result.effort;
    reasoningFeedback.textContent = 'Guardado para la próxima ejecución.';
  } catch {
    reasoningFeedback.textContent = 'No se pudo guardar. Vuelve a intentarlo.';
  } finally {
    reasoningSelect.value = state.settingsOverview.reasoningEffort ?? '';
    reasoningSelect.disabled = false;
  }
}
reasoningSelect.addEventListener('change', saveReasoningEffort);

function renderSettingsOverview(data) {
  if (!data || typeof data !== 'object') return;
  state.settingsOverview = data;
  reasoningSelect.value = data.reasoningEffort ?? '';
  reasoningSelect.disabled = data.reasoningEffort === undefined;
  reasoningFeedback.textContent = data.reasoningEffort === null ? 'Elige un nivel para reparar la configuración.' : '';
  renderDefaultStyle(data.visualStyles);
  renderApiSettings(data.apis || {});
  renderVoiceSettings();
  renderFlowAccounts();
  renderTikTokAccounts(data.tiktok);
  renderStorageSettings(data);
}

async function loadSettingsOverview() {
  const res = await fetch('/api/fabrica/settings/overview');
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || 'No se pudo cargar la configuración.');
  renderSettingsOverview(data);
  return data;
}

async function openSettingsView(opts = {}) {
  const hasOpts = Boolean(opts && typeof opts === 'object');
  const desiredSection = hasOpts && typeof opts.section === 'string' ? opts.section : null;
  const fromWorkspaceId =
    hasOpts && typeof opts.returnProjectId === 'string'
      ? opts.returnProjectId
      : projectWorkspaceView && !projectWorkspaceView.hidden && state.activeProjectId
        ? state.activeProjectId
        : null;
  const returnSection =
    hasOpts && typeof opts.returnSection === 'string'
      ? opts.returnSection
      : fromWorkspaceId && state.activeProjectId === fromWorkspaceId
        ? state.activeSection
        : state.returnWorkspaceSection || null;
  state.returnWorkspaceSection = fromWorkspaceId ? returnSection : null;
  await showProjectsHomeScreen('settings', {
    returnProjectId: fromWorkspaceId,
    settingsSection: desiredSection || state.activeSettingsSection || 'appearance',
  });
}

homeOpenSettingsBtn?.addEventListener('click', () => openSettingsView());
wsOpenSettingsBtn?.addEventListener('click', () => openSettingsView({ returnProjectId: state.activeProjectId }));

settingsCategoryNav?.addEventListener('click', (event) => {
  const btn = event.target?.closest?.('[data-settings-section]');
  if (!btn) return;
  setSettingsSection(btn.getAttribute('data-settings-section') || 'appearance');
});

settingsDefaultViewRadios?.addEventListener?.('change', (event) => {
  const input = event.target?.closest?.('input[name="studio-default-view"]');
  if (!input) return;
  const mode = input.value === 'factory' ? 'factory' : 'bento';
  state.workspaceViewMode = mode;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('fabrica_workspace_view_mode', mode);
    }
  } catch {}
  showToast(
    editorialDialogFeedback,
    `Vista predeterminada actualizada a ${mode === 'factory' ? 'Fábrica 2.5D' : 'Bento'}.`,
    'success',
  );
});

function setFlowBusy(busy) {
  settingsFlowInspectBtn.disabled = settingsFlowLoginBtn.disabled = busy;
  flowAddButton.disabled = flowDefaultButton.disabled = flowBackupToggle.disabled = flowRemoveButton.disabled = busy;
  for (const control of document.querySelectorAll('#settings-flow-manager input, #settings-flow-add-form :is(button,input)')) {
    control.disabled = busy;
  }
}

function showFlowAddForm(open) {
  flowAddButton.setAttribute('aria-expanded', String(open));
  flowAddForm.hidden = !open;
  flowFeedback.hidden = true;
  if (open) flowNewEmail.focus?.();
  else {
    flowNewEmail.value = '';
    flowAddButton.focus?.();
  }
}

async function changeFlowAccount(method, body) {
  if (settingsFlowInspectBtn.disabled) return;
  setFlowBusy(true);
  flowFeedback.hidden = true;
  try {
    const response = await fetch('/api/fabrica/flow/accounts', {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok || !data.flowAccounts?.accounts.some(a => a.id === data.accountId)) {
      throw new Error(data?.error?.message || 'No se pudo guardar la cuenta.');
    }
    state.settingsOverview = { ...state.settingsOverview, flow: data.flow, flowAccounts: data.flowAccounts };
    if (body.makeDefault) {
      const overview = state.settingsOverview;
      overview.paths = { ...overview.paths, ...data.paths };
      overview.pathStatus = { ...overview.pathStatus, ...data.pathStatus };
      renderStorageSettings(overview);
    }
    state.selectedFlowId = data.accountId;
    if (method === 'POST') showFlowAddForm(false);
    const message = method === 'DELETE' ? 'Cuenta quitada de la Fábrica.'
      : method === 'POST' ? 'Cuenta agregada. Verifica el acceso a Ciro.'
      : body.makeDefault ? 'Cuenta predeterminada actualizada.'
      : body.backup ? 'Respaldo habilitado. La cuenta debe estar verificada y disponible.' : 'Cuenta reservada para pruebas.';
    showToast(flowFeedback, message, 'success');
  } catch (error) {
    showToast(flowFeedback, error.message, 'error');
  } finally {
    setFlowBusy(false);
    renderFlowAccounts();
    const selected = flowAccountList.querySelector('input:checked');
    if (method === 'DELETE') selected?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: 'nearest' });
  }
}

flowAccountList?.addEventListener('change', event => {
  if (settingsFlowInspectBtn.disabled) return;
  const account = state.settingsOverview?.flowAccounts?.accounts.find(a => a.id === event.target.value);
  if (!account) return;
  state.selectedFlowId = account.id;
  flowFeedback.hidden = true;
  if (editorialDialogFeedback) editorialDialogFeedback.hidden = true;
  renderFlowSelection(account);
});
flowAddButton?.addEventListener('click', () => showFlowAddForm(flowAddForm.hidden));
document.getElementById('settings-flow-add-cancel')?.addEventListener('click', () => showFlowAddForm(false));
flowAddForm?.addEventListener('submit', event => {
  event.preventDefault();
  return changeFlowAccount('POST', { email: flowNewEmail.value.trim(), backup: false });
});
flowDefaultButton?.addEventListener('click', () =>
  changeFlowAccount('PATCH', { id: state.selectedFlowId, makeDefault: true }));
flowRemoveButton?.addEventListener('click', () => {
  const account = selectedFlowAccount();
  if (!account || flowRemoveButton.hidden || flowRemoveButton.disabled) return;
  openConfirmDeleteDialog({
    title: 'Quitar cuenta de Flow',
    message: `¿Quitar ${account.email} de la lista de la Fábrica?`,
    scope: 'Tu cuenta de Google, el perfil local y los videos se conservan. Para volver a usar ese perfil, agrega el mismo correo.',
    confirmLabel: 'Quitar cuenta',
    onConfirm: () => changeFlowAccount('DELETE', { id: account.id }),
  });
});
flowBackupToggle?.addEventListener('change', () =>
  changeFlowAccount('PATCH', { id: state.selectedFlowId, backup: flowBackupToggle.checked }));

async function checkFlowSession(action) {
  const login = action === 'login';
  const button = login ? settingsFlowLoginBtn : settingsFlowInspectBtn;
  if (button.disabled) return;
  const account = selectedFlowAccount();
  const accountId = account?.id;
  setFlowBusy(true);
  flowFeedback.hidden = true;
  renderSettingsStatus('flow', login ? 'Esperando acceso…' : 'Verificando…');
  settingsFlowMeta.textContent = login ? 'Completa el acceso en Chrome.' : 'Comprobando la cuenta, el saldo, el editor, Ciro y los ajustes de generación.';
  settingsFlowConfig.textContent = 'Consultando…';
  settingsFlowBinding.textContent = 'Consultando…';
  settingsFlowBinding.className = 'settings-check';
  settingsFlowBindingDetail.textContent = 'La consulta conserva los borradores del editor.';
  settingsFlowConfig.className = 'settings-check';
  settingsFlowConfigDetail.textContent = 'La consulta no genera videos.';
  if (editorialDialogFeedback) editorialDialogFeedback.hidden = true;
  const previous = account ? account.flow : state.settingsOverview?.flow;
  let flow;
  let errorCode;
  try {
    const res = await fetch(`/api/fabrica/flow/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId, ...(!login && { verifyLive: true }) }),
    });
    const data = await res.json();
    if (accountId && data.flow && (data.accountId !== accountId || (data.flow.accountId && data.flow.accountId !== accountId))) {
      throw new Error('La respuesta de Flow no corresponde a la cuenta seleccionada.');
    }
    flow = data.flow;
    if (!res.ok || !flow) {
      errorCode = data?.error?.code;
      throw new Error(data?.error?.message || 'No se pudo verificar Google Flow.');
    }
    if (flow.liveVerified && flowWasVerified(flow)) {
      if (!login && accountId && (!flow.creditBalance || flow.creditBalance.checkedAt === previous?.creditBalance?.checkedAt)) {
        showToast(flowFeedback, 'No se pudo actualizar el saldo de esta cuenta.');
      }
      if (flowPauseNotice(flow)) {
        showToast(editorialDialogFeedback, 'Cuenta verificada sin cambiar la pausa de envíos.');
      } else if (flow.prepared && flow.bindingVerified && !flow.bindingIssue && flow.configurationVerified && !flow.configurationIssue) {
        showToast(editorialDialogFeedback, '✓ Cuenta, editor, personaje y ajustes verificados.', 'success');
      } else if (!flow.bindingVerified || flow.bindingIssue) {
        showToast(editorialDialogFeedback, 'Cuenta conectada. Falta confirmar la selección de Ciro.');
      } else {
        showToast(editorialDialogFeedback, 'Cuenta conectada. Falta confirmar los ajustes de generación.');
      }
    } else if (flow.sessionStatus === 'expired' || flow.sessionStatus === 'wrong_account') {
      showToast(editorialDialogFeedback, 'Inicia sesión con la cuenta configurada de Google Flow.', 'error');
    } else {
      showToast(editorialDialogFeedback, 'Vuelve a verificar la conexión con Flow.');
    }
  } catch (err) {
    errorCode ||= 'FLOW_CHECK_FAILED';
    if (!flow && flowBrowserNotices[errorCode]) flow = previous;
    flow = { ...(flow || { expectedEmail: previous?.expectedEmail, sessionStatus: 'unverified' }), liveVerified: false };
    showToast(editorialDialogFeedback, err.message, 'error');
  } finally {
    setFlowBusy(false);
    const registry = state.settingsOverview?.flowAccounts;
    if (accountId && registry) {
      const target = registry.accounts.find(a => a.id === accountId);
      if (!flow.creditBalance && previous?.creditBalance) flow = { ...flow, creditBalance: previous.creditBalance };
      if (target) Object.assign(target, { flow, errorCode, login });
      state.settingsOverview = { ...state.settingsOverview, flow: accountId === registry.defaultId ? flow : state.settingsOverview.flow };
      renderFlowAccounts();
    } else {
      state.settingsOverview = { ...state.settingsOverview, flow };
      renderFlowSettings(flow, errorCode, login);
    }
  }
}

settingsFlowInspectBtn?.addEventListener('click', () => checkFlowSession('inspect'));
settingsFlowLoginBtn?.addEventListener('click', () => checkFlowSession('login'));

clearCacheBtn?.addEventListener('click', async () => {
  clearCacheBtn.disabled = true;
  try {
    const res = await fetch('/api/cache/clear', { method: 'POST' });
    const data = await res.json();
    if (!res.ok || !data.cleared) throw new Error(data.error?.message || 'No se pudo limpiar la caché.');
    const current = await loadSettingsOverview();
    const message = data.removedFiles === 1 ? 'Se eliminó un archivo temporal.' : `Se eliminaron ${data.removedFiles} archivos temporales.`;
    showToast(editorialDialogFeedback, message, current.temporaryFiles === 0 ? 'success' : 'info');
  } catch (err) {
    showToast(editorialDialogFeedback, err.message, 'error');
  } finally {
    clearCacheBtn.disabled = false;
  }
});

syncVoicesBtn?.addEventListener('click', async () => {
  if (syncVoicesBtn.disabled) return;
  syncVoicesBtn.disabled = true;
  voiceSettingsFeedback.hidden = true;
  renderVoiceSettings();
  try {
    const res = await fetch('/api/voices', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || data.error || !Array.isArray(data.remoteReplicatedVoices)) throw new Error('No se pudo verificar la voz en Gemini.');
    if (Array.isArray(data.localVoices)) state.localVoices = data.localVoices;
    state.remoteVoices = data.remoteReplicatedVoices;
    state.voiceCheck = { ok: true, at: new Date().toISOString() };
  } catch {
    state.remoteVoices = [];
    state.voiceCheck = { ok: false };
  } finally {
    syncVoicesBtn.disabled = false;
    renderVoiceCards();
  }
});

async function handleCloneAudioUpload(file, type) {
  if (!file) return;
  const badge = type === 'source' ? sourceBadge : consentBadge;
  const meta = type === 'source' ? sourceFileMeta : consentFileMeta;
  const preview = type === 'source' ? sourcePreview : consentPreview;

  const input = type === 'source' ? sourceAudioInput : consentAudioInput;
  input.disabled = true;
  state[type + 'WavBase64'] = null;
  preview.hidden = true;
  preview.removeAttribute('src');
  cloneFeedback.hidden = true;
  badge.textContent = 'Convirtiendo…';
  try {
    const rawB64 = await fileToRawBase64(file);
    const res = await fetch('/api/convert-audio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileBase64: rawB64, fileName: file.name }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'Error al convertir audio.');

    if (type === 'source' && (data.durationSec < 10 || data.durationSec > 30)) {
      throw new Error('La muestra debe durar entre 10 y 30 segundos.');
    }
    if (type === 'source') state.sourceWavBase64 = data.wavBase64;
    else state.consentWavBase64 = data.wavBase64;

    if (badge) badge.textContent = `✓ ${Number(data.durationSec || 0).toFixed(1)}s`;
    if (meta) meta.textContent = data.fileName;
    if (preview) {
      preview.src = `data:audio/wav;base64,${data.wavBase64}`;
      preview.hidden = false;
    }
  } catch (err) {
    meta.textContent = file.name;
    if (badge) badge.textContent = 'Error';
    showToast(cloneFeedback, err.message, 'error');
  } finally { input.disabled = false; }
}

sourceAudioInput?.addEventListener('change', (e) => handleCloneAudioUpload(e.target.files?.[0], 'source'));
consentAudioInput?.addEventListener('change', (e) => handleCloneAudioUpload(e.target.files?.[0], 'consent'));

cloneForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.sourceWavBase64) {
    showToast(cloneFeedback, 'Sube la muestra de voz (10–30 segundos) para este registro.', 'error');
    return;
  }
  if (!state.consentWavBase64) {
    showToast(cloneFeedback, 'Selecciona el audio de consentimiento para registrar el tono.', 'error');
    return;
  }
  if (!voiceDisplayNameInput.value.trim()) return showToast(cloneFeedback, 'Escribe un nombre.', 'error');
  for (const el of cloneForm.elements) el.disabled = true;
  cloneSubmitBtn.textContent = 'Validando…';
  try {
    const registerKey = voiceRegisterKeySelect.value;
    const res = await fetch('/api/voices/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        registerKey,
        displayName: voiceDisplayNameInput?.value.trim() || REGISTER_LABELS[registerKey] || 'Voz Ciro',
        sourceAudioBase64: state.sourceWavBase64,
        consentAudioBase64: state.consentWavBase64 || '',
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'Error al clonar voz.');

    if (Array.isArray(data.localVoices)) state.localVoices = data.localVoices;
    state.voiceCheck = null;
    cloneForm.reset();
    state.sourceWavBase64 = state.consentWavBase64 = null;
    for (const audio of [sourcePreview, consentPreview]) {
      audio.hidden = true;
      audio.removeAttribute('src');
    }
    sourceBadge.textContent = 'Requerido';
    sourceFileMeta.textContent = 'WAV 24 kHz auto';
    renderVoiceCards();
    showToast(
      cloneFeedback,
      'Gemini aceptó y registró la voz.',
      'success',
    );
  } catch (err) {
    showToast(cloneFeedback, err.message, 'error');
  } finally {
    for (const el of cloneForm.elements) el.disabled = false;
    cloneSubmitBtn.textContent = 'Validar y registrar en Gemini';
  }
});

// ============================================================================
// ETAPAS 2 (FLOW) Y 5 (POSTPRODUCCIÓN / PAQUETE TIKTOK) — SOLO LECTURA
// ============================================================================
function presenterProgress(overview) {
  const rows = overview?.presenterAppearances || [];
  const missing = rows.filter(row => row.status === 'substituted').length;
  const done = rows.filter(row => ['ready','recovered'].includes(row.status)).length;
  return {
    rows, finished: rows.length > 0 && done + missing === rows.length,
    summary: rows.length ? `${done}/${rows.length} apariciones de Ciro` +
      (missing ? ` · ${missing} con imágenes alternativas` : '') : '',
  };
}

function renderPresenterSchedule(overview, scenes) {
  const target = document.getElementById('presenter-schedule');
  const {rows} = presenterProgress(overview);
  target.hidden = !rows.length;
  const role = {hook:'Apertura', inset:'Intervención', closing:'Cierre'};
  const labels = {ready:'Generada', recovered:'Recuperada', substituted:'Sustituida', planned:'Planificada'};
  const at = ms => {
    const tenths = Math.round(ms / 100);
    return Math.floor(tenths / 600) + ':' + ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
  };
  const clips = new Map(scenes.map(sc => [sc.scene, sc.status]));
  target.innerHTML = rows.map(row => {
    const generated = row.status === 'planned' && row.scenes?.length && row.scenes.every(n => clips.get(n) === 'ready');
    const state = generated ? 'ready' : row.status;
    const kind = row.mode === 'full' ? 'Pantalla completa' :
      (row.mode === 'circle' ? 'Círculo' : 'Busto') + (row.side === 'right' ? ' · derecha' : ' · izquierda');
    const reason = flowPauseLabels[row.reason] || flowBrowserNotices[row.reason] || {
      FLOW_DIALOGUE_OMISSION: 'Desajuste de voz', MEDIA_REUSE_ONLY: 'Solo recursos existentes',
      FLOW_AUTH_REQUIRED: 'Sesión cerrada',
      FLOW_CHROME_MISSING: 'Chrome no disponible', FLOW_CONFIGURATION_MISMATCH: 'Ajustes distintos',
      FLOW_CHARACTER_NOT_BOUND: 'Personaje sin confirmar', FLOW_TILE_REJECTED: 'Toma rechazada',
      FLOW_COMPOSER_OCCUPIED: 'Borrador abierto en Flow',
      FLOW_SUBMIT_UNCERTAIN: 'Envío sin confirmar',
    }[row.reason];
    const description = state === 'substituted' ? 'Imágenes alternativas' + (reason ? ' · ' + reason : '') :
      kind + (row.requestedMode === 'bust' && row.mode === 'circle' ? ' · sin recorte' : '');
    const tone = state === 'substituted' ? 'is-warn' : state === 'planned' ? '' : 'is-ok';
    return `<div class="presenter-slot">
      <span class="presenter-time">${at(Number(row.startMs))} – ${at(Number(row.endMs))}</span>
      <div><strong>${escapeHtml(role[row.role] || 'Ciro')}</strong><span>${escapeHtml(description)}</span></div>
      <span class="meta-tag ${tone}" title="${escapeHtml(row.reason || '')}">${escapeHtml(labels[state] || 'Pendiente')}</span>
    </div>`;
  }).join('');
}

function renderFabricaPanels() {
  const proj = getActiveProject();
  if (!proj) return;
  renderResearchStagePanel(proj);
  const current = state.fabricaStatus[proj.id] || {};
  const flow = current.flow || {};
  const render = current.render || {};
  const overview = current.episodeOverview || null;
  const stale = Boolean(proj.localDirty);
  const scenes = Array.isArray(flow.scenes) ? flow.scenes : [];

  renderPresenterSchedule(stale ? null : overview, scenes);
  const flowStatus = document.getElementById('flow-stage-status');
  if (flowStatus) {
    const flowRangeLbl = getProjectBlockRangeLabel(proj);
    const reqFlowCount = getRequiredFlowScenes(proj).length;
    const totalBpCount = Array.isArray(proj.blueprint?.escenas) ? proj.blueprint.escenas.length : 0;
    const message = presenterProgress(overview).summary || flow.message ||
        current.message ||
        (scenes.length
          ? `${scenes.filter((s) => s.file || s.url).length}/${scenes.length} clips ${flowRangeLbl} del presentador registrados en Google Flow.`
          : totalBpCount > 0 && reqFlowCount === 0
            ? 'Episodio 100% Modo: visual (0 clips requeridos en Google Flow).'
            : `El director elige las intervenciones de Ciro una vez preparada la voz.`);
    const progress = flow.progress;
    const counters = progress && scenes.length
      ? ` · ${progress.submitted} enviadas · ${progress.identified} identificadas · ${progress.downloaded} descargadas · ${progress.approved} aprobadas · ${progress.covered} cubiertas con visuales`
      : '';
    flowStatus.textContent = stale
      ? 'Guarda el guion y prepara la nueva revisión antes de utilizar los clips.'
      : message + counters;
  }
  const flowChat = document.getElementById('flow-chat-request');
  if (flowChat) {
    flowChat.textContent = `Consulta las apariciones de Ciro en «${proj.name}» (proyecto ${proj.id}).`;
  }

  const sceneLabels = {
    ready: '✓ Registrado',
    completed: '✓ Registrado',
    missing_video: '⚠ Cobertura visual',
    pending: 'Pendiente',
    failed: 'Falló',
    blocked: 'Bloqueado',
    stale: 'Desactualizado',
    running: 'En generación',
  };
  const attemptLabels = {
    reserved: 'Envío reservado', submitted: 'Enviado a Flow', identified: 'Tarjeta identificada',
    generating: 'Generando en Flow', ready: 'Listo para descargar', downloaded: 'MP4 descargado', validated: 'MP4 validado',
  };
  const flowScenesContainer = document.getElementById('flow-stage-scenes');
  if (flowScenesContainer) {
    flowScenesContainer.innerHTML = scenes
      .map((sc) => {
        const num = Number(sc.scene);
        const downloadable = !stale && flow.status !== 'stale' && (sc.file || sc.url) && Number.isFinite(num);
        const clipUrl = downloadable ? fabricaFileUrl(proj.id, 'flow', num) : '';
        const omittedWords = Array.isArray(sc.validation?.omittedWords) ? sc.validation.omittedWords : [];
        const repeatedSpans = Array.isArray(sc.validation?.repeatedSpans) ? sc.validation.repeatedSpans : [];
        const covPct = typeof sc.validation?.coverageRatio === 'number' ? Math.round(sc.validation.coverageRatio * 100) : null;
        const tailTrunc = Boolean(sc.validation?.tailTruncated);
        const tierSuffix = sc.validation?.gateTier === 'hybrid_whisper' ? ' · Whisper' : '';
        const omitTooltip = omittedWords.length ? ` title="Omitidas: ${escapeHtml(omittedWords.join(', '))}"` : '';
        const stutterTooltip = repeatedSpans.length
          ? ` title="Repetición: ${escapeHtml(repeatedSpans.map((r) => r.text || r).join(' | '))}"`
          : '';
        const dialogueTag =
          sc.validation?.dialogue === 'verified'
            ? `<span class="meta-tag is-ok">✓ Diálogo íntegro${tierSuffix}</span>`
            : sc.validation?.dialogue === 'stutter_detected'
              ? `<span class="meta-tag is-warn"${stutterTooltip}>⚠ Tartamudeo${tierSuffix}</span>`
              : sc.validation?.dialogue === 'omissions_detected'
                ? `<span class="meta-tag is-warn"${omitTooltip}>⚠ ${tailTrunc ? 'Cola truncada' : `${omittedWords.length || 1} omis.`}${covPct !== null ? ` (${covPct}%)` : ''}${tierSuffix}</span>`
                : '';
        const voiceDurNum = Number(sc.duration || 0);
        const flowDurNum = Number(sc.flowSpec?.durationSec ?? sc.flowDurationSec ?? 0);
        const beatTag = Array.isArray(sc.sourceBeatIds) && sc.sourceBeatIds.length ? ` (${sc.sourceBeatIds.join('+')})` : '';
        const durLabel =
          voiceDurNum > 0
            ? flowDurNum > 0 && Math.abs(flowDurNum - voiceDurNum) >= 0.45
              ? ` · ${formatCleanSec(voiceDurNum)}s voz → ${flowDurNum}s Flow`
              : ` · ${formatCleanSec(voiceDurNum)}s`
            : '';
        const attempt = sc.visualAttempt;
        const submission = attempt?.submissions?.at(-1);
        const phaseLabel = sc.status === 'pending' ? attemptLabels[submission?.phase] : null;
        const failure = sc.missingReason || attempt?.reason;
        return `
          <div class="flow-stage-row">
            <div class="flow-stage-row-info">
              <strong>Escena ${escapeHtml(String(sc.scene))}${escapeHtml(beatTag)}${escapeHtml(durLabel)}</strong>
              <span class="meta-tag">${escapeHtml(phaseLabel || sceneLabels[sc.status] || sc.status || 'Pendiente')}</span>
              ${submission?.candidate ? '<span class="meta-tag">Toma candidata</span>' : ''}
              ${failure ? `<span class="meta-tag is-warn">${escapeHtml(failure)}</span>` : ''}
              ${dialogueTag}
            </div>
            <div class="action-cluster">
              ${
                downloadable
                  ? `<button type="button" class="btn btn-ghost btn-xs" data-preview-flow-url="${escapeHtml(clipUrl)}" data-preview-flow-scene="${num}">▶ Monitor</button><a class="btn btn-secondary btn-xs" href="${clipUrl}" download>Descargar clip</a>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    flowScenesContainer.querySelectorAll('[data-preview-flow-url]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const num = Number(btn.getAttribute('data-preview-flow-scene'));
        selectMonitorScene(num, 'flow', true);
      });
    });
  }

  renderDocumentsSection(proj);
  const cut=stale ? null : studioCut(current);
  const published=cut?.key==='final';
  const postStatus=document.getElementById('postproduction-status');
  if(postStatus)postStatus.textContent=cut?.statusText || (stale||render.status==='stale'||current.preview?.status==='stale'
    ? 'Entradas modificadas. Reanuda la producción para revisar el nuevo corte.'
    : current.delivery==='creative'?'Video en preparación.':'Pendiente de revisión independiente.');
  const postChat=document.getElementById('postproduction-chat-request');
  const copyCommand=document.getElementById('postproduction-copy-command');
  if(copyCommand)copyCommand.hidden=Boolean(cut);
  if(postChat)postChat.textContent=cut?'':projectChatInstruction(proj);
  const summary=document.getElementById('episode-postprod-summary');
  if(summary){summary.hidden=!published||!overview?.review;summary.textContent=published?overview?.review||'':'';}
  const videoReview = published && overview?.videoReview;
  const reviewPanel = document.getElementById('episode-video-review');
  if (reviewPanel) {
    reviewPanel.hidden = !videoReview;
    document.getElementById('episode-review-notes').textContent = [videoReview?.blind ? 'Primera impresión · '+videoReview.blind : '',videoReview?.observations].filter(Boolean).join('\n\n');
    const story = videoReview?.story || [];
    const comparison = document.getElementById('episode-story-reading');
    if (comparison) {
      comparison.hidden = !story.length;
      document.getElementById('episode-story-passages').textContent = story.map(row => [
        [row.at + ' s', row.idea].filter(Boolean).join(' · '),
        row.action && 'Sin sonido · ' + [row.action, row.consequence].filter(Boolean).join(' '),
        row.meaning && 'Con audio · ' + row.meaning,
        row.evidence && 'Crítica · ' + row.evidence,
        row.sound && 'Sonido · ' + row.sound,
      ].filter(Boolean).join('\n')).join('\n\n');
    }
    const intervals = videoReview?.reads || [];
    document.getElementById('episode-review-windows').textContent = intervals.map(row => {
      const parts = [row.stage, row.start + '–' + row.end + ' s'].filter(Boolean);
      if (row.frames) parts.push(row.fps + ' fps', row.frames + (row.frames === 1 ? ' imagen' : ' imágenes'));
      if (row.audio) parts.push('audio');
      return parts.join(' · ');
    }).join('\n');
  }
  const resultBox = document.getElementById('postproduction-result');
  if (resultBox) resultBox.hidden = !cut;

  const download = document.getElementById('postproduction-download');
  if (cut) {
    const {url}=cut;
    download?.setAttribute('href', url+'&download=1');
    const title=document.getElementById('postproduction-title');
    if(title){
      title.textContent='Entrega TikTok';
      title.classList.toggle('is-final',published);
      title.classList.toggle('is-generated',!published);
    }

    const deliverables=overview?.deliverables;
    const hasCover = Boolean(deliverables?.coverAvailable && deliverables?.coverUrl);
    const deliveryMetaEl = document.getElementById('postproduction-delivery-meta');
    if (deliveryMetaEl) {
      deliveryMetaEl.textContent = [ 'MP4', hasCover ? 'Portada' : 'Portada pendiente', deliverables?.tiktokMdAvailable ? 'Descripción' : 'Descripción pendiente' ].join(' · ');
    }
    if (previewCoverInMonitorBtn) previewCoverInMonitorBtn.hidden = !hasCover;
    if (postproductionCoverDownload) {
      postproductionCoverDownload.hidden = !hasCover;
      if (hasCover) postproductionCoverDownload.href = `${deliverables.coverUrl}&download=1`;
    }

    const hasMd = Boolean(deliverables?.tiktokMdAvailable && deliverables?.tiktokMdUrl);
    const thumb = document.getElementById('tiktok-thumbnail');
    if (thumb && hasCover && thumb.getAttribute('src') !== deliverables.coverUrl) thumb.setAttribute('src', deliverables.coverUrl);
    const saveButton = document.getElementById('save-tiktok');
    if (saveButton) saveButton.hidden = !hasMd || !hasCover;
    if (postproductionMdDownload) {
      postproductionMdDownload.hidden = !hasMd;
      if (hasMd) postproductionMdDownload.href = `${deliverables.tiktokMdUrl}&download=1`;
    }
    if (tiktokMdPreviewDetails) {
      if (hasMd && tiktokMdPreviewDetails.hidden) tiktokMdPreviewDetails.open = true;
      tiktokMdPreviewDetails.hidden = !hasMd;
      const mdCacheKey = tiktokMdCacheKey(proj, render);
      if (hasMd && state.tiktokMdCache[mdCacheKey] !== undefined) {
        if (tiktokMdPreviewCode) tiktokMdPreviewCode.textContent = state.tiktokMdCache[mdCacheKey];
      } else {
        if (tiktokMdPreviewCode) tiktokMdPreviewCode.textContent = '';
        if (hasMd && tiktokMdPreviewDetails.open) {
          loadTikTokMarkdownPreview(proj);
        }
      }
    }
  } else {
    download?.removeAttribute('href');
    if (previewCoverInMonitorBtn) previewCoverInMonitorBtn.hidden = true;
    if (postproductionCoverDownload) postproductionCoverDownload.hidden = true;
    if (postproductionMdDownload) postproductionMdDownload.hidden = true;
    if (tiktokMdPreviewDetails) tiktokMdPreviewDetails.hidden = true;
  }

  updateTopbarAndFlowStepper();
  syncAdaptiveStageLayout(proj, state.activeSection);
}

function tiktokMdCacheKey(proj, render) {
  if (!proj?.id) return '';
  const r = render || state.fabricaStatus[proj.id]?.render || {};
  return `${proj.id}:${state.fabricaStatus[proj.id]?.episodeOverview?.deliverables?.tiktokMdUrl || ''}:${r.sha256 || r.deliveredSha256 || r.url || ''}`;
}

async function loadTikTokMarkdownPreview(proj) {
  if (!proj || proj.localDirty) return;
  const statusEntry = state.fabricaStatus[proj.id] || {};
  const mdUrl = statusEntry.episodeOverview?.deliverables?.tiktokMdUrl;
  const cacheKey = tiktokMdCacheKey(proj, statusEntry.render);
  if (!mdUrl || !cacheKey) return;
  if (state.tiktokMdCache[cacheKey] !== undefined) {
    if (state.activeProjectId === proj.id && tiktokMdPreviewCode) {
      tiktokMdPreviewCode.textContent = state.tiktokMdCache[cacheKey];
    }
    return;
  }
  try {
    const res = await fetch(mdUrl);
    if (res.ok) {
      const text = await res.text();
      state.tiktokMdCache[cacheKey] = text;
      if (state.activeProjectId === proj.id && tiktokMdPreviewCode) {
        if (cacheKey === tiktokMdCacheKey(proj)) tiktokMdPreviewCode.textContent = text;
      }
    }
  } catch {}
}

tiktokMdPreviewDetails?.addEventListener('toggle', async () => {
  if (!tiktokMdPreviewDetails.open) return;
  const proj = getActiveProject();
  if (proj) await loadTikTokMarkdownPreview(proj);
});

document.getElementById('copy-tiktok')?.addEventListener('click', async () => {
  const feedback = document.getElementById('postproduction-feedback');
  try {
    const text = tiktokMdPreviewCode.textContent;
    if (!text) throw new Error('La descripción aún no está disponible.');
    await navigator.clipboard.writeText(text);
    showToast(feedback, 'Descripción copiada.', 'success');
  } catch (error) { showToast(feedback, error.message, 'error'); }
});

document.getElementById('save-tiktok')?.addEventListener('click', async event => {
  const proj = getActiveProject();
  if (!proj || proj.localDirty) return;
  const status = state.fabricaStatus[proj.id];
  const sha = (status.render?.status === 'ready' ? status.render : status.preview)?.sha256;
  const button = event.currentTarget;
  const feedback = document.getElementById('postproduction-feedback');
  button.disabled = true;
  try {
    const response = await fetch(`/api/fabrica/projects/${encodeURIComponent(proj.id)}/save-package`, {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({sha}),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || 'No se guardó el paquete.');
    showToast(feedback, 'Guardado en ' + body.dir, 'success');
  } catch (error) { showToast(feedback, error.message, 'error'); }
  finally { button.disabled = false; }
});

previewFinalInMonitorBtn?.addEventListener('click', () => {
  const proj = getActiveProject();
  if (!proj || proj.localDirty) return;
  const cut=studioCut(state.fabricaStatus[proj.id]);
  if (!cut) return;
  state.monitorSelectionByProject[proj.id] = cut;
  renderStudioMonitor(proj, { autoPlay: true });
});

previewCoverInMonitorBtn?.addEventListener('click', () => {
  const proj = getActiveProject();
  const coverUrl = state.fabricaStatus[proj?.id]?.episodeOverview?.deliverables?.coverUrl;
  if (proj && coverUrl) {
    state.monitorSelectionByProject[proj.id] = { key: 'cover', label: 'Portada', kind: 'image', url: coverUrl };
    renderStudioMonitor(proj);
  }
});

async function syncHydratedProjectsIfNeeded(projectId, prevStatus, nextStatus) {
  const proj = state.projects.find((p) => p.id === projectId);
  if (!proj || proj.localDirty || state.dirtyScriptProjectId === projectId) return;
  const voiceStage = nextStatus?.stages?.find((s) => s.id === 'voice')?.status;
  const montageStage = nextStatus?.stages?.find((s) => s.id === 'montage')?.status;
  const prevTelAt = prevStatus?.telemetry?.updatedAt || null;
  const nextTelAt = nextStatus?.telemetry?.updatedAt || null;
  const revisionChanged = Boolean(
    nextStatus?.project?.revision &&
      proj.sessionMeta?.revision &&
      proj.sessionMeta.revision !== nextStatus.project.revision,
  );
  const prevResearchAt = prevStatus?.research?.updatedAt || null;
  const nextResearchAt = nextStatus?.research?.updatedAt || null;
  const needsHydration =
    (voiceStage === 'ready' && !isPreparationReady(proj)) ||
    (montageStage === 'ready' && !getCurrentFinalVideo(proj)) ||
    (nextStatus?.research?.status === 'ready' && !String(proj.scriptText || '').trim()) ||
    Boolean(nextResearchAt && nextResearchAt !== prevResearchAt) ||
    revisionChanged ||
    Boolean(nextTelAt && nextTelAt !== prevTelAt);
  if (!needsHydration) return;
  try {
    const res = await fetch('/api/projects');
    if (!res.ok) return;
    const data = await res.json();
    if (!Array.isArray(data.projects)) return;
    const dirtyIds = new Set(state.projects.filter((p) => p.localDirty).map((p) => p.id));
    state.projects = data.projects.map((incoming) => {
      if (dirtyIds.has(incoming.id) || state.dirtyScriptProjectId === incoming.id) {
        return state.projects.find((p) => p.id === incoming.id) || incoming;
      }
      return incoming;
    });
    if (state.activeProjectId === projectId) {
      const refreshed = getActiveProject();
      if (refreshed && !refreshed.localDirty) {
        if (bpTextInput && document.activeElement !== bpTextInput) {
          bpTextInput.value = refreshed.scriptText || '';
          updateBpWordCount();
        }
        renderUnifiedProductionSection(refreshed);
      }
    }
  } catch {}
}

async function refreshFabricaStatus(showError = false) {
  const projectId = state.activeProjectId;
  if (!projectId || state.fabricaRefreshingProject === projectId) return;
  state.fabricaRefreshingProject = projectId;
  try {
    const prevStatus = state.fabricaStatus[projectId] || null;
    const response = await fetch(`/api/fabrica/projects/${encodeURIComponent(projectId)}/status`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message || result.error || 'No se pudo consultar la producción.');
    state.fabricaStatus[projectId] = result;
    await syncHydratedProjectsIfNeeded(projectId, prevStatus, result);
    if (state.activeProjectId === projectId) {
      renderFabricaPanels();
      const proj = getActiveProject();
      if (proj) {
        if (!proj.localDirty) renderUnifiedProductionSection(proj);
        syncStageDisclosure(proj);
      }
      updateTopbarAndFlowStepper();
      syncFactoryCanvasState(projectId);
    }
  } catch (error) {
    if (state.activeProjectId === projectId) {
      const statusEl = document.getElementById(
        state.activeSection === 'historia'
          ? 'story-stage-status'
          : state.activeSection === 'flow'
            ? 'flow-stage-status'
            : 'postproduction-status',
      );
      if (statusEl) statusEl.textContent = error.message;
      if (showError) showToast(document.getElementById('postproduction-feedback'), error.message, 'error');
    }
  } finally {
    if (state.fabricaRefreshingProject === projectId) state.fabricaRefreshingProject = null;
  }
}

document.getElementById('refresh-story-btn')?.addEventListener('click', () => refreshFabricaStatus(true));
document.getElementById('refresh-flow-btn')?.addEventListener('click', () => refreshFabricaStatus(true));
document.getElementById('refresh-postproduction-btn')?.addEventListener('click', () => refreshFabricaStatus(true));

// ============================================================================
// ETAPA 0: INVESTIGACIÓN, REGISTRO ANTI-REPETICIÓN Y BIBLIA EDITORIAL
// ============================================================================
function formatEstMinutesSec(totalSec) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}

let activeResearchSubtab = 'script';

function setResearchSubtab(nextTab = 'script', { focusTab = false } = {}) {
  const target = nextTab === 'dossier' ? 'dossier' : 'script';
  activeResearchSubtab = target;
  const pairs = [
    { key: 'script', tab: researchTabBtnScript, panel: researchTabpanelScript },
    { key: 'dossier', tab: researchTabBtnDossier, panel: researchTabpanelDossier },
  ];
  for (const { key, tab, panel } of pairs) {
    const isSel = key === target;
    if (tab) {
      tab.setAttribute('aria-selected', isSel ? 'true' : 'false');
      tab.setAttribute('tabindex', isSel ? '0' : '-1');
      if (typeof tab.toggleAttribute === 'function') {
        tab.toggleAttribute('focusgroupstart', isSel);
      }
      if (isSel && focusTab) tab.focus?.();
    }
    if (panel) {
      if (isSel) {
        panel.hidden = false;
        panel.removeAttribute?.('hidden');
      } else {
        panel.hidden = 'until-found';
        panel.setAttribute?.('hidden', 'until-found');
      }
    }
  }
}

researchTabBtnScript?.addEventListener?.('click', () => setResearchSubtab('script'));
researchTabBtnDossier?.addEventListener?.('click', () => setResearchSubtab('dossier'));
researchTabpanelScript?.addEventListener?.('beforematch', () => setResearchSubtab('script'));
researchTabpanelDossier?.addEventListener?.('beforematch', () => setResearchSubtab('dossier'));
researchRepromoteLink?.addEventListener?.('click', () => researchPromoteBtn?.click?.());

researchViewTablist?.addEventListener?.('keydown', (event) => {
  const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  event.preventDefault();
  if (event.key === 'Home') {
    setResearchSubtab('script', { focusTab: true });
  } else if (event.key === 'End') {
    setResearchSubtab('dossier', { focusTab: true });
  } else {
    setResearchSubtab(activeResearchSubtab === 'script' ? 'dossier' : 'script', { focusTab: true });
  }
});

function updateResearchDraftCounter() {
  if (!researchDraftStats || !researchDraftTextarea) return;
  const text = String(researchDraftTextarea.value || '').trim();
  const words = text ? text.split(/\s+/).filter(Boolean).length : 0;
  const proj = getActiveProject();
  const detail = proj ? state.researchDetailByProject[proj.id] : null;
  const summary = proj ? state.fabricaStatus[proj.id]?.research : null;
  const savedScript = typeof detail?.scriptDraft === 'string' ? detail.scriptDraft.trim() : null;
  const calibratedSec =
    savedScript !== null && text === savedScript && Number.isFinite(Number(summary?.estimatedDurationSec || detail?.estimatedDurationSec))
      ? Number(summary?.estimatedDurationSec || detail?.estimatedDurationSec)
      : Math.round(words / 3);
  researchDraftStats.textContent = `${words} pal · ~${formatEstMinutesSec(calibratedSec)}`;
}

function formatResearchInlineMd(rawText) {
  let out = escapeHtml(String(rawText || ''));
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  return out;
}

function parseResearchMarkdownForReading(markdownText) {
  const text = String(markdownText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return { sectionsHtml: '', sourceNotesByUrl: new Map() };

  const lines = text.split('\n');
  const sections = [];
  let current = null;
  const sourceNotesByUrl = new Map();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#\s+/.test(line) && !/^##/.test(line)) {
      continue;
    }
    const h2 = line.match(/^#{2,3}\s+(.+)$/);
    if (h2) {
      current = { heading: h2[1].trim(), blocks: [] };
      sections.push(current);
      continue;
    }
    if (!current) {
      current = { heading: 'Notas de investigación', blocks: [] };
      sections.push(current);
    }
    const bullet = line.match(/^[-*]\s+(.+)$/);
    if (bullet) {
      const itemText = bullet[1].trim();
      const urlMatch = itemText.match(/(https?:\/\/[^\s)>]+)/);
      if (urlMatch && /fuentes|sources|referencias/i.test(current.heading)) {
        const cleanUrl = urlMatch[1].replace(/[.,;:]+$/, '');
        const note = itemText
          .replace(urlMatch[0], '')
          .replace(/^[\s—–:-]+/, '')
          .trim();
        if (note) sourceNotesByUrl.set(cleanUrl, note);
        continue;
      }
      const prev = current.blocks[current.blocks.length - 1];
      if (prev && prev.type === 'list') {
        prev.items.push(itemText);
      } else {
        current.blocks.push({ type: 'list', items: [itemText] });
      }
    } else {
      current.blocks.push({ type: 'p', text: line });
    }
  }

  const visibleSections = sections.filter(
    (sec) => sec.blocks.length > 0 && !/fuentes|sources|referencias/i.test(sec.heading),
  );
  const sectionsHtml = visibleSections
    .map((sec) => {
      const cleanHeading = sec.heading.replace(/^\d+\.\s*/, '');
      const bodyHtml = sec.blocks
        .map((blk) =>
          blk.type === 'list'
            ? `<ul class="doc-article-list">${blk.items.map((it) => `<li>${formatResearchInlineMd(it)}</li>`).join('')}</ul>`
            : `<p class="doc-article-p">${formatResearchInlineMd(blk.text)}</p>`,
        )
        .join('');
      return `
        <section class="doc-article-section">
          <h3 class="doc-section-heading">${escapeHtml(cleanHeading)}</h3>
          ${bodyHtml}
        </section>
      `;
    })
    .join('');

  return { sectionsHtml, sourceNotesByUrl };
}

function extractUrlHostLabel(rawUrl) {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return 'web';
  }
}

const researchDetailLoadingByProject = {};

async function loadProjectResearchDetail(projectId, showError = false) {
  if (!projectId) return null;
  if (researchDetailLoadingByProject[projectId]) return null;
  researchDetailLoadingByProject[projectId] = true;
  try {
    const res = await fetch(`/api/fabrica/projects/${encodeURIComponent(projectId)}/research`);
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.research) {
      state.researchDetailByProject[projectId] = data.research;
      if (state.activeProjectId === projectId) {
        const proj = getActiveProject();
        if (proj) renderResearchStagePanel(proj);
      }
      return data.research;
    }
  } catch (err) {
    if (showError) showToast(researchFeedback, err.message || 'No se pudo cargar Etapa 0.', 'error');
  } finally {
    delete researchDetailLoadingByProject[projectId];
  }
  return null;
}

function renderResearchStagePanel(proj) {
  if (!proj) return;
  const summary = state.fabricaStatus[proj.id]?.research || null;
  const detail = state.researchDetailByProject[proj.id] || null;
  const research = detail && detail.present ? { ...(summary || {}), ...detail } : summary;
  const status = research?.status || (proj.scriptText?.trim() ? 'skipped' : 'pending');

  const needsDetail = !detail?.present || (summary?.updatedAt &&
    (!detail.updatedAt || Date.parse(summary.updatedAt) > Date.parse(detail.updatedAt)));
  if (summary?.present && needsDetail && state.activeProjectId === proj.id) {
    loadProjectResearchDetail(proj.id, false);
  }

  wsPanelInvestigacion?.classList?.toggle?.('has-research', Boolean(research?.present));
  wsPanelInvestigacion?.classList?.toggle?.('is-ready', status === 'ready');

  if (researchChatRequest) researchChatRequest.textContent = projectChatInstruction(proj);

  const creative = state.fabricaStatus[proj.id]?.delivery === 'creative';
  const gate0 = creative ? null : state.fabricaStatus[proj.id]?.stageAudits?.research;
  const gate0Applicable = Boolean(gate0?.applicable);
  const gate0Passed = !gate0Applicable || Boolean(gate0?.passed && gate0?.current);
  const gate0Failed = gate0Applicable && gate0?.status === 'fail';
  const gate0Running = state.fabricaStatus[proj.id]?.telemetry?.activeOp?.stage === 'research';

  if (researchStageStatus) {
    researchStageStatus.textContent =
      creative && status === 'ready' ? 'Guion listo para el corte creativo.' : status === 'ready'
        ? gate0Passed
          ? `Etapa 0 aprobada por Subcerebro 1 (Gate 0) y promovida a 1. Voz (${research.wordCount || 0} pal · ~${formatEstMinutesSec(research.estimatedDurationSec)} · ${research.sourcesCount || 0} fuentes).`
          : gate0Running
            ? `Borrador guardado (${research.wordCount || 0} pal · ${research.sourcesCount || 0} fuentes). Subcerebro 1 está auditando fuentes, tono y oralidad (Gate 0)...`
            : gate0Failed
              ? `Gate 0 detectó ajustes pendientes (intento ${gate0.attempt || 1}/${gate0.maxAttempts || 2}): ${gate0.summary || 'revisar observaciones del Subcerebro 1.'}`
              : `Borrador listo (${research.wordCount || 0} pal · ${research.sourcesCount || 0} fuentes). Pendiente de auditoría independiente Gate 0 (Subcerebro 1) antes de sintetizar voz.`
        : creative && status === 'drafting' ? 'Borrador guardado. El flujo creativo pasa directamente a la locución.'
        : status === 'drafting'
          ? `Investigación y borrador listos en Etapa 0 (${research.wordCount || 0} pal · ~${formatEstMinutesSec(research.estimatedDurationSec)}). Promueve a 1. Voz cuando quieras continuar.`
          : status === 'stale'
            ? 'El guion en 1. Voz fue editado después de promover Etapa 0. Puedes conservar el de 1. Voz o re-promover este borrador.'
            : status === 'skipped'
              ? 'Etapa 0 opcional omitida: este proyecto recibió su guion directo en 1. Voz sin afectar ninguna etapa posterior.'
              : 'El encargo orienta el guion, la investigación y la dirección audiovisual.';
  }

  if (!research?.present) {
    if (researchMetaStrip) researchMetaStrip.hidden = true;
    if (researchContentGrid) researchContentGrid.hidden = true;
    if (researchSaveDraftBtn) researchSaveDraftBtn.hidden = true;
    if (researchPromoteBtn) researchPromoteBtn.hidden = true;
    if (researchGotoVoiceBtn) researchGotoVoiceBtn.hidden = true;
    if (researchRepromoteLink) researchRepromoteLink.hidden = true;
    if (researchEmptyBox) researchEmptyBox.hidden = false;
    if (researchEmptyLabel) {
      const mins = Number(proj.targetMinutes) || 0;
      const minLbl = mins === 1 ? '1 minuto' : `${mins} minutos`;
      researchEmptyLabel.textContent =
        status === 'skipped'
          ? 'Guion ingresado directo en 1. Voz. Etapa 0 es 100% opcional para proyectos manuales o anteriores.'
          : mins > 0
            ? `Duración prevista de ${minLbl} (~${Math.round(mins * 180)} palabras · 9:16). Usa «Copiar prompt» para continuar en el chat o escribe tu guion en 1. Voz.`
            : 'Usa «Copiar prompt» para continuar en el chat o escribe tu guion en 1. Voz.';
    }
    return;
  }

  if (researchEmptyBox) researchEmptyBox.hidden = true;
  if (researchContentGrid) researchContentGrid.hidden = false;
  setResearchSubtab(activeResearchSubtab);

  if (researchMetaStrip) {
    const modeLabel = research.mode === 'directed' ? 'Dirigido' : 'Autónomo';
    const targetLabel = research.targetMinutes ? `Meta ${research.targetMinutes} min` : 'Sin meta fija';
    const estLabel = `~${formatEstMinutesSec(research.estimatedDurationSec)} (${research.wordCount || 0} pal)`;
    const dedupCls =
      research.dedupVerdict === 'clear'
        ? 'doc-meta-ok'
        : research.dedupVerdict === 'overlap_warning'
          ? 'doc-meta-warn'
          : '';
    const dedupText =
      creative ? 'Modo creativo' : research.dedupVerdict === 'clear'
        ? '✓ Tema inédito'
        : research.dedupVerdict === 'overlap_warning'
          ? '⚠ Ángulo diferenciado'
          : 'Registrado';
    const gate0Chip = gate0Applicable
      ? gate0Passed
        ? '<span class="doc-meta-ok">✓ Gate 0 sellado</span>'
        : gate0Running
          ? '<span class="doc-meta-warn">● Gate 0 auditando…</span>'
          : gate0Failed
            ? `<span class="doc-meta-warn">⚠ Gate 0 falló (${gate0.attempt || 1}/${gate0.maxAttempts || 2})</span>`
            : '<span class="doc-meta-warn">⏳ Gate 0 pendiente</span>'
      : '';
    const metaParts = [
      `<span>${escapeHtml(modeLabel)}</span>`,
      research.pillar ? `<span>${escapeHtml(research.pillar)}</span>` : '',
      `<span>${escapeHtml(targetLabel)} · ${escapeHtml(estLabel)}</span>`,
      `<span>${Number(research.sourcesCount || 0)} fuentes</span>`,
      `<span class="${dedupCls}">${escapeHtml(dedupText)}</span>`,
      gate0Chip,
    ].filter(Boolean);
    researchMetaStrip.hidden = false;
    researchMetaStrip.innerHTML = metaParts.join('<span class="doc-meta-sep" aria-hidden="true">·</span>');
  }

  if (researchThesisText) {
    researchThesisText.textContent = research.thesis || '';
    if (researchThesisText.parentElement) researchThesisText.parentElement.hidden = !research.thesis && !research.angle;
  }
  if (researchAngleText) {
    if (research.angle) {
      researchAngleText.hidden = false;
      researchAngleText.textContent = `Ángulo: ${research.angle}`;
    } else {
      researchAngleText.hidden = true;
      researchAngleText.textContent = '';
    }
  }

  const terms = Array.isArray(research.keyTerms) ? research.keyTerms : [];
  const examples = Array.isArray(research.examplesUsed) ? research.examplesUsed : [];
  if (researchConceptsBlock) {
    researchConceptsBlock.hidden = terms.length === 0 && examples.length === 0;
  }
  if (researchTermsGroup) researchTermsGroup.hidden = terms.length === 0;
  if (researchTermsList) {
    researchTermsList.innerHTML = terms.map((t) => `<span class="doc-term-token">${escapeHtml(t)}</span>`).join('');
  }
  if (researchExamplesGroup) researchExamplesGroup.hidden = examples.length === 0;
  if (researchExamplesList) {
    researchExamplesList.innerHTML = examples.map((ex) => `<li>${escapeHtml(ex)}</li>`).join('');
  }

  const parsedMd = parseResearchMarkdownForReading(detail?.researchMarkdown || '');
  if (researchRenderedMd) {
    researchRenderedMd.hidden = !parsedMd.sectionsHtml;
    researchRenderedMd.innerHTML = parsedMd.sectionsHtml;
  }

  const sources = Array.isArray(research.sources) ? research.sources : [];
  if (researchSourcesCountPill) {
    researchSourcesCountPill.hidden = sources.length === 0;
    researchSourcesCountPill.textContent = `${sources.length}`;
  }
  if (researchSourcesList) {
    researchSourcesList.innerHTML = sources.length
      ? sources
          .map((url) => {
            const host = extractUrlHostLabel(url);
            const note = parsedMd.sourceNotesByUrl.get(url) || '';
            return `
              <div class="doc-source-row">
                <a class="doc-source-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">
                  <span class="doc-source-host">${escapeHtml(host)}</span>
                  <span>↗ ${escapeHtml(url)}</span>
                </a>
                ${note ? `<p class="doc-source-note">${formatResearchInlineMd(note)}</p>` : ''}
              </div>
            `;
          })
          .join('')
      : '<span class="meta-text">Sin fuentes externas registradas.</span>';
  }

  if (researchRawMd) {
    researchRawMd.textContent = detail?.researchMarkdown || '';
    if (researchRawMd.parentElement) researchRawMd.parentElement.hidden = !detail?.researchMarkdown;
  }

  const baseFileUrl = `/api/fabrica/projects/${encodeURIComponent(proj.id)}/file`;
  if (researchDlMd) {
    researchDlMd.href = `${baseFileUrl}?kind=research-md&download=1`;
    researchDlMd.hidden = !detail?.researchMarkdown;
  }
  if (researchDlScript) {
    researchDlScript.href = `${baseFileUrl}?kind=script-md&download=1`;
    researchDlScript.hidden = false;
  }

  if (researchDraftTextarea && document.activeElement !== researchDraftTextarea && detail && typeof detail.scriptDraft === 'string') {
    researchDraftTextarea.value = detail.scriptDraft;
  }
  const isPromotedClean = status === 'ready' && gate0Passed;
  const automatic = creative && Boolean(state.fabricaStatus[proj.id]?.progress?.active);
  if (researchDraftTextarea) researchDraftTextarea.readOnly = automatic;
  if (researchSaveDraftBtn) researchSaveDraftBtn.hidden = automatic;
  if (researchPromoteBtn) {
    researchPromoteBtn.hidden = automatic || isPromotedClean || (gate0Applicable && !gate0Passed);
    researchPromoteBtn.textContent = 'Promover a 1. Voz →';
    researchPromoteBtn.className = 'btn btn-primary btn-xs';
  }
  if (researchGotoVoiceBtn) {
    researchGotoVoiceBtn.hidden = !isPromotedClean;
  }
  if (researchRepromoteLink) {
    researchRepromoteLink.hidden = automatic || !isPromotedClean;
  }
  if (researchDraftCadenceNote) {
    const estBlocks = research.estimatedDurationSec ? Math.max(1, Math.ceil(Number(research.estimatedDurationSec) / 9)) : null;
    researchDraftCadenceNote.textContent = creative ? 'La locución marca el ritmo del montaje.' : isPromotedClean
      ? `✓ Aprobado y enviado a 1. Voz${estBlocks ? ` · ~${estBlocks} bloques Flow` : ''} · Edita libremente aquí antes de sintetizar.`
      : gate0Running
        ? '● Revisor independiente (Gate 0) auditando fuentes y borrador antes de enviar a 1. Voz...'
        : gate0Failed
          ? `⚠ Borrador con ajustes pendientes (Gate 0 intento ${gate0.attempt || 1}/${gate0.maxAttempts || 2}) · Aún no enviado a 1. Voz.`
          : gate0Applicable && !gate0Passed
            ? '⏳ Borrador guardado · Se enviará a 1. Voz automáticamente cuando apruebe el Revisor (Gate 0).'
            : 'Cadencia Ciro 1.0x (~180 pal/min · texto hablado limpio).';
  }
  updateResearchDraftCounter();
}

function renderEditorialDialog(catalog) {
  if (!catalog) return;
  const pillars = catalog.pillarRotation?.rankedPillars || [];
  const topics = Array.isArray(catalog.existingTopics) ? catalog.existingTopics : [];
  const selectedPillar = editorialPillarFilter?.value || 'all';

  if (editorialPillarsStrip) {
    editorialPillarsStrip.innerHTML = pillars
      .map((p) => {
        const isNext = catalog.pillarRotation?.recommendedPillar?.id === p.id;
        return `<span class="meta-tag ${isNext ? 'is-accent' : ''}" title="${escapeHtml(p.description || '')}">${escapeHtml(p.name)}: ${p.totalVideos}${isNext ? ' · siguiente' : ''}</span>`;
      })
      .join('');
  }

  if (editorialPillarFilter) {
    const currentVal = editorialPillarFilter.value || 'all';
    editorialPillarFilter.innerHTML = [
      '<option value="all">Todos los pilares</option>',
      ...pillars.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${p.totalVideos})</option>`),
    ].join('');
    editorialPillarFilter.value = pillars.some((p) => p.id === currentVal) ? currentVal : 'all';
  }

  const filtered =
    selectedPillar && selectedPillar !== 'all'
      ? topics.filter((t) => t.pillar === selectedPillar)
      : topics;

  if (editorialTopicsCount) {
    editorialTopicsCount.textContent = `${filtered.length} ${filtered.length === 1 ? 'tema' : 'temas'}`;
  }
  if (editorialTabRegistryCount) {
    editorialTabRegistryCount.textContent = String(topics.length);
  }

  if (editorialTopicsList) {
    if (!filtered.length) {
      editorialTopicsList.innerHTML = '<li class="meta-text">No hay temas registrados para este filtro.</li>';
    } else {
      editorialTopicsList.innerHTML = filtered
        .slice()
        .reverse()
        .map((t) => {
          const statusCls = t.status === 'delivered' ? 'is-ok' : 'is-accent';
          const statusLbl = t.status === 'delivered' ? '✓ Entregado' : '● En producción';
          const durLbl = t.durationSec ? formatEstMinutesSec(t.durationSec) : t.wordCount ? `${t.wordCount} pal` : '—';
          const termsHtml = (t.keyTerms || []).slice(0, 6).map((k) => `<span class="meta-tag">${escapeHtml(k)}</span>`).join('');
          return `
            <li class="editorial-topic-card">
              <div class="editorial-topic-head">
                <strong class="editorial-topic-title">${escapeHtml(t.title)}</strong>
                <div class="bar-title-group">
                  <span class="meta-tag">${escapeHtml(t.pillar || 'general')}</span>
                  <span class="meta-tag">${escapeHtml(durLbl)}</span>
                  <span class="meta-tag ${statusCls}">${statusLbl}</span>
                </div>
              </div>
              <p class="editorial-topic-thesis">${escapeHtml(t.thesis || '')}</p>
              ${termsHtml ? `<div class="research-chips-row">${termsHtml}</div>` : ''}
            </li>
          `;
        })
        .join('');
    }
  }

  if (editorialStyleTextarea && typeof catalog.styleProfile === 'string') {
    editorialStyleTextarea.value = catalog.styleProfile;
  }
}

async function loadEditorialCatalog({ sync = false } = {}) {
  const res = await fetch(`/api/fabrica/editorial${sync ? '?sync=1' : ''}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || 'No se pudo cargar el Registro Editorial.');
  state.editorialCatalog = data;
  renderEditorialDialog(data);
  return data;
}

function formatCompactCount(num) {
  const n = Number(num);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}

const RADAR_PILLAR_META = {
  'dev-automatizacion': {
    chipName: 'Agentes, Codex y RAG',
    shortName: 'Agentes, Codex, Skills y RAG',
    name: 'Agentes, Codex, Skills y RAG',
  },
  'tendencias-noticias': {
    chipName: 'Modelos y Big Tech',
    shortName: 'Modelos de IA y Big Tech',
    name: 'Modelos de IA y Big Tech',
  },
  'ia-vida-trabajo': {
    chipName: 'Trabajo y estudio',
    shortName: 'IA práctica: trabajo y estudio',
    name: 'IA práctica: trabajo y estudio',
  },
  'negocios-errores': {
    chipName: 'Empresas Tech',
    shortName: 'Empresas Tech, dinero y fallos',
    name: 'Empresas Tech, dinero y fallos',
  },
  'psicologia-tech': {
    chipName: 'Curiosidades IA',
    shortName: 'Curiosidades y aprendizaje en IA',
    name: 'Curiosidades y aprendizaje en IA',
  },
};

const RADAR_PILLAR_ORDER = [
  'dev-automatizacion',
  'tendencias-noticias',
  'ia-vida-trabajo',
  'negocios-errores',
  'psicologia-tech',
];

function getRadarPillarMeta(pillarId) {
  const fromCatalog = (state.editorialCatalog?.pillarRotation?.rankedPillars || []).find((p) => p.id === pillarId);
  const fallback = RADAR_PILLAR_META[pillarId];
  return {
    id: pillarId || 'general',
    chipName: fallback?.chipName || fallback?.shortName || fromCatalog?.name || pillarId || 'General',
    shortName: fallback?.shortName || fromCatalog?.name || pillarId || 'General',
    name: fromCatalog?.name || fallback?.name || pillarId || 'General',
    description: fromCatalog?.description || '',
  };
}

function formatIsoDurationShort(iso) {
  const m = String(iso || '').match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return '';
  const h = Number(m[1] || 0);
  const min = Number(m[2] || 0);
  const sec = Number(m[3] || 0);
  if (!h && !min && !sec) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(min)}:${pad(sec)}` : `${min}:${pad(sec)}`;
}

function setEditorialDialogTab(tabKey = 'registry') {
  const target = ['registry', 'style'].includes(tabKey) ? tabKey : 'registry';
  state.activeEditorialTab = target;
  const tabButtons = editorialDialogTablist?.querySelectorAll?.('[data-editorial-tab]') || [];
  tabButtons.forEach((btn) => {
    const key = btn.getAttribute('data-editorial-tab');
    const isSel = key === target;
    btn.setAttribute('aria-selected', isSel ? 'true' : 'false');
    btn.tabIndex = isSel ? 0 : -1;
    btn.toggleAttribute?.('focusgroupstart', isSel);
  });
  const panels = [
    ['registry', document.getElementById('ed-panel-registry')],
    ['style', document.getElementById('ed-panel-style')],
  ];
  panels.forEach(([key, panel]) => {
    if (!panel) return;
    if (key === target) {
      panel.removeAttribute?.('hidden');
      panel.hidden = false;
    } else {
      panel.setAttribute?.('hidden', 'until-found');
    }
  });
}

function buildRadarChatPrompt(it) {
  const cleanTitle = String(it?.title || 'Señal del radar').trim();
  const channel = String(it?.channelName || '').trim();
  const videoId = String(it?.videoId || '').trim();
  const radarId = String(it?.id || '').trim();
  const url = String(it?.url || '').trim();
  return [
    'Quiero un video de 3 minutos usando como referencia esta señal del Radar:',
    `- Título: ${cleanTitle}`,
    channel ? `- Canal: ${channel}` : '',
    videoId ? `- videoId: ${videoId}` : (radarId ? `- radarId: ${radarId}` : ''),
    url ? `- URL: ${url}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function renderRadarSignalCardHtml(it) {
  const lang = String(it.lang || 'en').toLowerCase();
  const langLbl = lang.toUpperCase();
  const pillarId = it.pillar || 'tendencias-noticias';
  const isYt = Boolean(it.videoId);
  const sourceKind = String(it.sourceKind || '');
  const sourceBadge =
    isYt
      ? '<span class="radar-source-badge is-yt">YT</span>'
      : sourceKind === 'hacker_news'
        ? '<span class="radar-source-badge is-hn">HN</span>'
        : sourceKind === 'github_trending'
          ? '<span class="radar-source-badge is-gh">GH</span>'
          : '<span class="radar-source-badge">NEWS</span>';
  const langBadge = `<span class="radar-source-badge${lang === 'zh' ? ' is-zh' : ''}">${escapeHtml(langLbl)}</span>`;
  const durStr = formatIsoDurationShort(it.durationIso);
  const outlierNum = Number(it.outlierRatio || 0);
  const multStr = outlierNum > 0 ? `×${outlierNum.toFixed(1)}` : '';
  const isHotOutlier = Boolean(it.isStrongOutlier || outlierNum >= 3);
  const ageStr = it.publishedAt ? formatRelativeDate(it.publishedAt) : it.ageDays ? `Hace ${Math.max(1, Math.round(it.ageDays))}d` : '';
  const scoreNum = Number(it.signalScore || 0);
  const scoreBadge =
    scoreNum > 0
      ? `<span class="radar-score-pill" title="Puntaje combinado de señal del Radar">Score <strong>${Math.round(scoreNum)}</strong></span>`
      : '';

  const statChips = [];
  if (outlierNum > 0) {
    const medianLabel = it.channelMedianViews ? ` sobre mediana de ${formatCompactCount(it.channelMedianViews)}` : '';
    statChips.push(
      `<span class="radar-stat-chip ${isHotOutlier ? 'is-hot' : 'is-mult'}" title="${escapeHtml(`${outlierNum.toFixed(1)}× vistas${medianLabel}`)}"><span aria-hidden="true">${isHotOutlier ? '🔥' : '↗'}</span><strong>${escapeHtml(multStr)}</strong></span>`,
    );
  }
  if (it.points) {
    statChips.push(
      `<span class="radar-stat-chip is-hot" title="Puntos en Hacker News"><span aria-hidden="true">▲</span><strong>${escapeHtml(formatCompactCount(it.points))}</strong><em>pts HN</em></span>`,
    );
    if (it.comments) {
      statChips.push(
        `<span class="radar-stat-chip" title="Comentarios en Hacker News"><span aria-hidden="true">💬</span><strong>${escapeHtml(formatCompactCount(it.comments))}</strong></span>`,
      );
    }
  } else if (it.stars) {
    statChips.push(
      `<span class="radar-stat-chip is-hot" title="Estrellas en GitHub"><span aria-hidden="true">★</span><strong>${escapeHtml(formatCompactCount(it.stars))}</strong></span>`,
    );
  } else if (it.views) {
    const medStr = it.channelMedianViews ? ` / ${formatCompactCount(it.channelMedianViews)} med.` : '';
    statChips.push(
      `<span class="radar-stat-chip is-primary" title="${escapeHtml(`${Number(it.views).toLocaleString('es-PE')} vistas${medStr}`)}"><strong>${escapeHtml(formatCompactCount(it.views))}</strong><em>vistas</em></span>`,
    );
  }

  if (isYt && it.views > 0 && Number(it.ageDays || 0) > 0) {
    const viewsPerHour = Math.round(Number(it.views) / Math.max(1, Number(it.ageDays) * 24));
    const velRatio = Number(it.velocityRatio || 0);
    if (viewsPerHour > 0) {
      const velHint = velRatio > 0 ? `Velocidad: ${formatCompactCount(viewsPerHour)} vistas/hora (×${velRatio.toFixed(1)} el ritmo normal del canal)` : `Velocidad: ${formatCompactCount(viewsPerHour)} vistas/hora`;
      statChips.push(
        `<span class="radar-stat-chip${velRatio >= 2 ? ' is-fast' : ''}" title="${escapeHtml(velHint)}"><span aria-hidden="true">⚡</span><strong>${escapeHtml(formatCompactCount(viewsPerHour))}/h</strong></span>`,
      );
    }
  }

  if (isYt && Number(it.likes || 0) > 0) {
    const engHint = `${Number(it.likes).toLocaleString('es-PE')} me gusta${it.comments ? ` · ${Number(it.comments).toLocaleString('es-PE')} comentarios` : ''}`;
    statChips.push(
      `<span class="radar-stat-chip" title="${escapeHtml(engHint)}"><span aria-hidden="true">👍</span><strong>${escapeHtml(formatCompactCount(it.likes))}</strong></span>`,
    );
  }

  const gap = it.spanishSaturation?.verdict || it.spanishGap;
  const ytEsHits = Number(it.spanishSaturation?.youtubeEsHits || 0);
  const gapHtml =
    gap === 'high_opportunity'
      ? '<span class="radar-gap-pill is-high" title="Alta brecha: poca o nula cobertura en español"><span aria-hidden="true">✦</span> Brecha ES alta</span>'
      : gap === 'medium_opportunity'
        ? '<span class="radar-gap-pill is-mid" title="Brecha media en español"><span aria-hidden="true">◐</span> Brecha ES media</span>'
        : gap === 'saturated'
          ? `<span class="radar-gap-pill is-sat" title="Ya hay cobertura en YouTube en español${ytEsHits ? ` (${ytEsHits} resultados)` : ''}"><span aria-hidden="true">●</span> Cubierto ES${ytEsHits ? ` (${ytEsHits})` : ''}</span>`
          : '';
  if (gapHtml) statChips.push(gapHtml);

  const mediaHtml = isYt
    ? `
      <div class="radar-card-media">
        <img
          class="radar-card-thumb"
          src="https://i.ytimg.com/vi/${encodeURIComponent(it.videoId)}/mqdefault.jpg"
          alt=""
          loading="lazy"
          decoding="async"
        >
        ${multStr ? `<span class="radar-thumb-mult${isHotOutlier ? ' is-hot' : ''}">${escapeHtml(multStr)}</span>` : ''}
        ${durStr ? `<span class="radar-thumb-dur">${escapeHtml(durStr)}</span>` : ''}
      </div>
    `
    : '';

  const cleanTitle = String(it.title || 'Señal del radar').trim();
  const promptText = buildRadarChatPrompt(it);
  const promptAttr = escapeHtml(promptText).replace(/\r?\n/g, '&#10;');
  const inspectBtnHtml = isYt
    ? `<button type="button" class="btn btn-secondary btn-xs" data-radar-inspect="${escapeHtml(it.videoId)}" data-radar-title="${escapeHtml(cleanTitle)}" data-radar-url="${escapeHtml(it.url || '')}" data-radar-channel="${escapeHtml(it.channelName || '')}" title="Abre el resumen completo del video generado por Gemini (tesis, datos, huecos y ángulo)">Resumir video</button>`
    : '';

  return `
    <article class="radar-signal-card" data-pillar="${escapeHtml(pillarId)}">
      <div class="radar-card-inner">
        ${mediaHtml}
        <div class="radar-card-body">
          <div class="radar-card-eyebrow">
            ${sourceBadge}
            ${langBadge}
            ${it.channelName ? `<span class="radar-channel-name" title="${escapeHtml(it.channelName)}">${escapeHtml(it.channelName)}</span>` : ''}
            ${ageStr ? `<span class="radar-age-label">· ${escapeHtml(ageStr)}</span>` : ''}
            ${scoreBadge}
          </div>
          <h3 class="radar-card-title">
            <a href="${escapeHtml(it.url || '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(cleanTitle)}</a>
          </h3>
          ${statChips.length ? `<div class="radar-card-metrics" aria-label="Estadísticas de la señal">${statChips.join('')}</div>` : ''}
        </div>
      </div>
      <footer class="radar-card-foot">
        <button
          type="button"
          class="btn btn-soft-accent btn-xs"
          data-radar-create="${escapeHtml(cleanTitle)}"
          data-radar-url="${escapeHtml(it.url || '')}"
          data-radar-channel="${escapeHtml(it.channelName || '')}"
          title="Abre el modal para elegir los minutos del video y crear el proyecto"
        >+ Crear</button>
        ${inspectBtnHtml}
        <button type="button" class="btn btn-ghost btn-xs" data-radar-copy="${promptAttr}" title="Copia la instrucción con título, canal, videoId y URL lista para pegar en el chat">Copiar para chat</button>
      </footer>
    </article>
  `;
}

function renderRadarPolicyExclusions(topicPolicy) {
  if (!editorialRadarExclusionsList) return;
  const terms = Array.isArray(topicPolicy?.excludedTerms) ? topicPolicy.excludedTerms : [];
  if (!terms.length) {
    editorialRadarExclusionsList.innerHTML = '<span class="radar-policy-label">ninguno</span>';
    return;
  }
  editorialRadarExclusionsList.innerHTML = terms
    .map(
      (term) => `
        <span class="radar-exclusion-chip">
          <span>${escapeHtml(term)}</span>
          <button type="button" class="radar-exclusion-remove" data-remove-exclusion="${escapeHtml(term)}" aria-label="Quitar exclusión ${escapeHtml(term)}">×</button>
        </span>
      `,
    )
    .join('');
}

async function saveRadarExcludedTerms(nextTerms) {
  const res = await fetch('/api/fabrica/editorial/radar/policy', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ excludedTerms: nextTerms }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || 'No se pudo actualizar el filtro editorial.');
  await loadEditorialRadar({ refresh: false });
  return data.topicPolicy;
}

function renderEditorialRadar(radarData) {
  if (!radarData) return;
  renderRadarPolicyExclusions(radarData.topicPolicy);
  const categoryFilter = state.radarCategoryFilter || 'all';
  const langFilter = editorialRadarLangFilter?.value || 'all';
  const sourceFilter = editorialRadarSourceFilter?.value || state.radarSourceFilter || 'all';
  const query = (editorialRadarSearchInput?.value ?? state.radarSearchQuery ?? '').trim().toLowerCase();
  const items = Array.isArray(radarData.opportunities) ? radarData.opportunities : [];

  const baseFiltered = items.filter((it) => {
    if (langFilter !== 'all' && it.lang !== langFilter) return false;
    if (sourceFilter !== 'all') {
      const sk = String(it.sourceKind || '');
      if (sourceFilter === 'youtube' && !sk.startsWith('youtube')) return false;
      if (sourceFilter !== 'youtube' && sk !== sourceFilter) return false;
    }
    if (query) {
      const hay = `${it.title || ''} ${it.channelName || ''} ${it.pillar || ''} ${it.snippet || ''}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const recommendedPillarId =
    radarData.recommendedPillar || state.editorialCatalog?.pillarRotation?.recommendedPillar?.id || null;

  const countsByPillar = {};
  for (const it of baseFiltered) {
    const pid = it.pillar || 'tendencias-noticias';
    countsByPillar[pid] = (countsByPillar[pid] || 0) + 1;
  }

  const orderedPillars = [
    ...RADAR_PILLAR_ORDER,
    ...Object.keys(countsByPillar).filter((k) => !RADAR_PILLAR_ORDER.includes(k)),
  ].sort((a, b) => {
    if (a === recommendedPillarId) return -1;
    if (b === recommendedPillarId) return 1;
    return (countsByPillar[b] || 0) - (countsByPillar[a] || 0);
  });

  if (editorialRadarCategories) {
    const pills = [
      { id: 'all', shortName: 'Todas', fullName: 'Todas las categorías', count: baseFiltered.length, isNext: false },
      ...orderedPillars.map((pid) => {
        const meta = getRadarPillarMeta(pid);
        return {
          id: pid,
          shortName: meta.chipName,
          fullName: meta.name,
          count: countsByPillar[pid] || 0,
          isNext: pid === recommendedPillarId,
        };
      }),
    ];
    editorialRadarCategories.innerHTML = pills
      .map((c) => {
        const isSel = c.id === categoryFilter;
        return `
          <button
            type="button"
            role="tab"
            class="radar-cat-btn"
            data-radar-cat="${escapeHtml(c.id)}"
            data-pillar="${escapeHtml(c.id)}"
            title="${escapeHtml(c.fullName)}"
            aria-selected="${isSel ? 'true' : 'false'}"
            tabindex="${isSel ? '0' : '-1'}"
            ${isSel ? 'focusgroupstart' : ''}
          >
            <span class="radar-cat-dot" aria-hidden="true"></span>
            <span>${escapeHtml(c.shortName)}</span>
            ${c.isNext ? '<span class="radar-cat-next-star" title="Siguiente pilar recomendado en rotación">★</span>' : ''}
            <span class="radar-cat-count">${c.count}</span>
          </button>
        `;
      })
      .join('');
  }

  const filtered =
    categoryFilter !== 'all'
      ? baseFiltered.filter((it) => (it.pillar || 'tendencias-noticias') === categoryFilter)
      : baseFiltered;

  if (editorialTabRadarCount) {
    editorialTabRadarCount.textContent = String(items.length);
  }
  if (editorialRadarBadge) {
    const visibleOutliers = filtered.filter((it) => it.isOutlier).length;
    editorialRadarBadge.textContent = `${filtered.length} señales · ${visibleOutliers} outliers`;
    editorialRadarBadge.className = 'meta-tag is-ok';
  }
  if (editorialRadarMeta) {
    const modeLbl = radarData.youtubeApiConfigured ? 'RSS + YouTube API v3 ($0)' : '100% gratis ($0)';
    const ytOk = Number(radarData.stats?.youtubeChannelsOk || 0);
    const maxDays = Number(radarData.maxAgeDays || 0);
    const windowLbl = maxDays > 0 ? ` · Máx. ${maxDays}d` : '';
    editorialRadarMeta.textContent = `${modeLbl} · ${ytOk} canales YT${windowLbl} · ${radarData.fromCache ? 'Caché' : 'En vivo'} · ${formatRelativeDate(radarData.generatedAt)}`;
  }
  if (!editorialRadarList) return;

  if (!filtered.length) {
    editorialRadarList.innerHTML = `
      <div class="empty-state-card">
        <p class="empty-state-title">Sin señales para este filtro</p>
        <p class="empty-state-desc">Cambia de categoría o pulsa <strong>Escanear radar</strong> para consultar las fuentes EN/ZH sin costo.</p>
      </div>
    `;
    return;
  }

  if (categoryFilter === 'all') {
    const groupsHtml = orderedPillars
      .map((pid) => {
        const list = baseFiltered.filter((it) => (it.pillar || 'tendencias-noticias') === pid);
        if (!list.length) return '';
        const meta = getRadarPillarMeta(pid);
        const isNext = pid === recommendedPillarId;
        const preview = list.slice(0, 4);
        const moreBtn =
          list.length > 4
            ? `<button type="button" class="btn-link" data-radar-drill-pillar="${escapeHtml(pid)}">Ver las ${list.length} señales →</button>`
            : '';
        return `
          <section class="radar-category-group" data-pillar="${escapeHtml(pid)}">
            <header class="radar-group-head">
              <div class="radar-group-title-wrap">
                <span class="radar-cat-dot" aria-hidden="true"></span>
                <h2 class="radar-group-title">${escapeHtml(meta.shortName)}</h2>
                <span class="radar-group-count">${list.length} ${list.length === 1 ? 'señal' : 'señales'}</span>
                ${isNext ? '<span class="radar-group-next-badge">Siguiente en rotación</span>' : ''}
              </div>
              ${moreBtn}
            </header>
            <div class="radar-cards-grid">
              ${preview.map(renderRadarSignalCardHtml).join('')}
            </div>
          </section>
        `;
      })
      .filter(Boolean)
      .join('');
    editorialRadarList.innerHTML = groupsHtml;
    return;
  }

  const meta = getRadarPillarMeta(categoryFilter);
  const isNext = categoryFilter === recommendedPillarId;
  editorialRadarList.innerHTML = `
    <section class="radar-category-group" data-pillar="${escapeHtml(categoryFilter)}">
      <header class="radar-group-head">
        <div class="radar-group-title-wrap">
          <span class="radar-cat-dot" aria-hidden="true"></span>
          <h2 class="radar-group-title">${escapeHtml(meta.name)}</h2>
          <span class="radar-group-count">${filtered.length} ${filtered.length === 1 ? 'señal' : 'señales'}</span>
          ${isNext ? '<span class="radar-group-next-badge">Siguiente en rotación</span>' : ''}
        </div>
        <button type="button" class="btn-link" data-radar-drill-pillar="all">← Ver todas las categorías</button>
      </header>
      <div class="radar-cards-grid">
        ${filtered.map(renderRadarSignalCardHtml).join('')}
      </div>
    </section>
  `;
}

async function loadEditorialRadar({ refresh = false } = {}) {
  const btnSpan = editorialRadarRefreshBtn?.querySelector?.('span');
  if (editorialRadarRefreshBtn) {
    editorialRadarRefreshBtn.disabled = true;
    if (btnSpan) btnSpan.textContent = refresh ? 'Escaneando...' : 'Cargando...';
    else editorialRadarRefreshBtn.textContent = refresh ? 'Escaneando...' : 'Cargando...';
  }
  try {
    const res = await fetch(`/api/fabrica/editorial/radar?limit=80${refresh ? '&refresh=1' : ''}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'No se pudo consultar el Radar.');
    state.editorialRadar = data;
    renderEditorialRadar(data);
    renderHomeEditorialPulse();
    return data;
  } finally {
    if (editorialRadarRefreshBtn) {
      editorialRadarRefreshBtn.disabled = false;
      if (btnSpan) btnSpan.textContent = 'Escanear radar';
      else editorialRadarRefreshBtn.textContent = 'Escanear radar';
    }
  }
}

async function openEditorialRegistryDialog(opts = {}) {
  const desiredTab = opts && typeof opts === 'object' && typeof opts.tab === 'string' ? opts.tab : 'registry';
  const fromWorkspaceId =
    opts && typeof opts === 'object' && typeof opts.returnProjectId === 'string'
      ? opts.returnProjectId
      : projectWorkspaceView && !projectWorkspaceView.hidden && state.activeProjectId
        ? state.activeProjectId
        : null;
  const targetView = desiredTab === 'radar' ? 'radar' : 'editorial';
  const subtab = desiredTab === 'style' ? 'style' : 'registry';
  await showProjectsHomeScreen(targetView, {
    returnProjectId: fromWorkspaceId,
    editorialSubtab: subtab,
  });
  if (targetView === 'editorial') {
    try {
      await loadEditorialCatalog({ sync: false });
    } catch (err) {
      showToast(editorialDialogFeedback, err.message, 'error');
    }
  } else {
    try {
      await loadEditorialRadar({ refresh: false });
    } catch (err) {
      showToast(editorialDialogFeedback, err.message, 'error');
    }
  }
}

refreshResearchBtn?.addEventListener('click', async () => {
  await refreshFabricaStatus(true);
  if (state.activeProjectId) await loadProjectResearchDetail(state.activeProjectId, true);
});
researchDraftTextarea?.addEventListener('input', updateResearchDraftCounter);
researchSaveDraftBtn?.addEventListener('click', async () => {
  const proj = getActiveProject();
  if (!proj?.id || !researchDraftTextarea) return;
  researchSaveDraftBtn.disabled = true;
  try {
    const res = await fetch(`/api/fabrica/projects/${encodeURIComponent(proj.id)}/research/draft`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scriptText: researchDraftTextarea.value }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'No se pudo guardar el borrador.');
    state.researchDetailByProject[proj.id] = data.research;
    await refreshFabricaStatus(false);
    showToast(researchFeedback, 'Borrador de Etapa 0 guardado.', 'success');
  } catch (err) {
    showToast(researchFeedback, err.message, 'error');
  } finally {
    researchSaveDraftBtn.disabled = false;
  }
});
researchPromoteBtn?.addEventListener('click', async () => {
  const proj = getActiveProject();
  if (!proj?.id) return;
  researchPromoteBtn.disabled = true;
  try {
    if (researchDraftTextarea && researchDraftTextarea.value.trim()) {
      await fetch(`/api/fabrica/projects/${encodeURIComponent(proj.id)}/research/draft`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scriptText: researchDraftTextarea.value }),
      });
    }
    const res = await fetch(`/api/fabrica/projects/${encodeURIComponent(proj.id)}/research/promote`, {
      method: 'POST',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'No se pudo promover el guion a 1. Voz.');
    state.researchDetailByProject[proj.id] = data.research;
    proj.scriptText = data.research?.scriptDraft || researchDraftTextarea?.value?.trim() || proj.scriptText;
    proj.localDirty = false;
    if (bpTextInput) bpTextInput.value = proj.scriptText || '';
    updateBpWordCount();
    await refreshFabricaStatus(false);
    showToast(researchFeedback, 'Guion promovido a 1. Voz 1.0x.', 'success');
    switchWorkspaceSection('textos');
  } catch (err) {
    showToast(researchFeedback, err.message, 'error');
  } finally {
    researchPromoteBtn.disabled = false;
  }
});

homeBrandBtn?.addEventListener('click', () => setHomeView('productions'));
homeNavProductions?.addEventListener('click', () => setHomeView('productions'));
homeNavRadar?.addEventListener('click', () => openEditorialRegistryDialog({ tab: 'radar' }));
homeOpenEditorialBtn?.addEventListener('click', () => openEditorialRegistryDialog({ tab: 'registry' }));
homeNavVisual?.addEventListener('click', () => setHomeView('visual'));

// ============================================================================
// Catálogo de estilos audiovisuales
// ============================================================================

function renderVisualSystemCatalog(data){
  if(!data)return;
  const bar=document.getElementById('visual-style-switcher-bar');
  if(visualSystemSummaryBadge)visualSystemSummaryBadge.textContent=data.styles.length+' estilos';
  const content=document.getElementById('style-content');
  if(!bar||!content)return;
  if(visualSystemNavCount)visualSystemNavCount.textContent=data.styles.length;
  bar.innerHTML=data.styles.map(({id,name,status})=>`<button type="button" class="visual-style-pill ${id===data.activeStyle?'is-selected':''}" data-style="${escapeHtml(id)}">${escapeHtml(name)}${status==='draft'?' · Borrador':''}</button>`).join('');
  bar.querySelectorAll('button').forEach(btn=>btn.onclick=()=>loadVisualSystemCatalog({force:true,styleId:btn.dataset.style}));
  const draft=data.status==='draft';
  const previews=(data.previews || []).filter(p=>p?.videoUrl);
  const anchors=(data.anchors || []).filter(a=>a?.imageUrl);
  const hasMedia=previews.length || anchors.length;
  content.innerHTML=`<h2>${escapeHtml(data.name)} · v${Number(data.version)||1}</h2>
  <p>${data.styleSpec.musicAllowed?'Admite música':'Sin música por defecto'}</p>
  ${draft?`<p role="status">Borrador · ${escapeHtml((data.issues||[]).join('. ') || 'Falta validar la muestra audiovisual.')}</p>`:''}
  ${draft?'':data.activeStyle===data.defaultStyle?'<span class="meta-tag">Predeterminado</span>':'<button class="btn btn-secondary btn-xs">Usar por defecto</button>'}
  ${hasMedia?`<div style="display:flex;flex-wrap:wrap;gap:1rem;margin:1rem 0">
  ${previews.map(({videoUrl},i)=>`<figure><video controls playsinline preload="metadata" width="225" src="${escapeHtml(videoUrl)}"></video><figcaption>${previews.length===1?'Muestra audiovisual':['Inicio','Desarrollo','Cierre'][i]}</figcaption></figure>`).join('')}
  ${anchors.map(a=>`<a href="${escapeHtml(a.imageUrl)}" target="_blank" rel="noopener"><img width="160" loading="lazy" src="${escapeHtml(a.imageUrl)}" alt="${escapeHtml(a.file)}"></a>`).join('')}</div>`:''}
  <details${hasMedia?'':' open'}><summary>Guía de dirección</summary><p style="white-space:pre-wrap">${escapeHtml(data.guideMarkdown)}</p></details>`;
  const button=content.querySelector('button');
  if(button)button.onclick=()=>activateVisualStyleAsDefault(data.activeStyle);
}
document.getElementById('save-episode-style')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.currentTarget, result=form.querySelector('output');
  try{
    const res=await fetch('/api/fabrica/visual-system/save',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:form.elements.namedItem('id').value,episode:form.elements.episode.value,replace:form.elements.replace.checked,draft:form.elements.draft.checked})});
    const data=await res.json();
    if(!res.ok)throw new Error(data.error.message);
    state.selectedVisualStyleId=data.activeStyle;
    renderVisualSystemCatalog(state.visualSystemCatalog=data);
    result.textContent=data.status==='draft'?'Borrador guardado. Revisa los requisitos del estilo.':'Estilo guardado y disponible para producir.';
  }catch(error){result.textContent=error.message;}
});
visualSystemRefreshBtn?.addEventListener('click',()=>loadVisualSystemCatalog({force:true}));
let visualSystemInFlight = false;
async function loadVisualSystemCatalog({ force = false, styleId = null } = {}) {
  const targetStyle = styleId ?? state.selectedVisualStyleId ?? null;
  if (visualSystemInFlight && !force) return state.visualSystemCatalog;
  if (state.visualSystemCatalog && !force && (!targetStyle || state.visualSystemCatalog.activeStyle === targetStyle)) {
    renderVisualSystemCatalog(state.visualSystemCatalog);
    return state.visualSystemCatalog;
  }
  visualSystemInFlight = true;
  try {
    const query = targetStyle ? `?style=${encodeURIComponent(targetStyle)}` : '';
    const res = await fetch(`/api/fabrica/visual-system${query}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'No se pudo cargar el Sistema Visual.');
    state.selectedVisualStyleId = data.activeStyle || targetStyle;
    state.visualSystemCatalog = data;
    renderVisualSystemCatalog(data);
    return data;
  } finally {
    visualSystemInFlight = false;
  }
}

async function activateVisualStyleAsDefault(styleId) {
  if (!styleId) return null;
  const res = await fetch('/api/fabrica/visual-system/active-style', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ styleId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || 'No se pudo activar el estilo visual.');
  state.selectedVisualStyleId = data.activeStyle || styleId;
  state.visualSystemCatalog = data;
  if (state.settingsOverview) {
    state.settingsOverview.visualStyles = { defaultStyle: data.defaultStyle, styles: data.styles };
    renderDefaultStyle(state.settingsOverview.visualStyles);
  }
  if (homeSettingsView.hidden) renderVisualSystemCatalog(data);
  return data;
}

openEditorialFromStage0Btn?.addEventListener('click', () =>
  openEditorialRegistryDialog({ tab: 'registry', returnProjectId: state.activeProjectId }),
);
homeReturnWorkspaceBtn?.addEventListener('click', () => {
  const pid = state.returnWorkspaceProjectId;
  const sec = state.returnWorkspaceSection;
  if (pid) openProjectWorkspace(pid, sec || null);
});

editorialDialogTablist?.addEventListener?.('click', (event) => {
  const tabBtn = event.target?.closest?.('[data-editorial-tab]');
  if (!tabBtn) return;
  setEditorialDialogTab(tabBtn.getAttribute('data-editorial-tab') || 'registry');
});
editorialDialogTablist?.addEventListener?.('keydown', (event) => {
  const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const tabs = Array.from(editorialDialogTablist.querySelectorAll('[data-editorial-tab]'));
  const idx = tabs.indexOf(document.activeElement);
  if (idx < 0 || !tabs.length) return;
  event.preventDefault();
  const nextIdx =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? tabs.length - 1
        : (idx + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  const nextTab = tabs[nextIdx];
  nextTab.focus?.();
  setEditorialDialogTab(nextTab.getAttribute('data-editorial-tab') || 'registry');
});

[
  ['registry', document.getElementById('ed-panel-registry')],
  ['style', document.getElementById('ed-panel-style')],
].forEach(([tabKey, panelEl]) => {
  panelEl?.addEventListener?.('beforematch', () => setEditorialDialogTab(tabKey));
});

editorialPillarFilter?.addEventListener('change', () => {
  renderEditorialDialog(state.editorialCatalog);
});
editorialRadarLangFilter?.addEventListener('change', () => {
  if (state.editorialRadar) renderEditorialRadar(state.editorialRadar);
});
editorialRadarSourceFilter?.addEventListener('change', () => {
  state.radarSourceFilter = editorialRadarSourceFilter.value || 'all';
  if (state.editorialRadar) renderEditorialRadar(state.editorialRadar);
});
editorialRadarSearchInput?.addEventListener('input', () => {
  state.radarSearchQuery = editorialRadarSearchInput.value || '';
  if (state.editorialRadar) renderEditorialRadar(state.editorialRadar);
});
editorialRadarCategories?.addEventListener('click', (event) => {
  const catBtn = event.target?.closest?.('[data-radar-cat]');
  if (!catBtn) return;
  state.radarCategoryFilter = catBtn.getAttribute('data-radar-cat') || 'all';
  if (state.editorialRadar) renderEditorialRadar(state.editorialRadar);
  catBtn.scrollIntoView?.({ block: 'nearest', inline: 'nearest', container: 'nearest' });
});
editorialRadarCategories?.addEventListener('keydown', (event) => {
  const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const tabs = Array.from(editorialRadarCategories.querySelectorAll('[data-radar-cat]'));
  const idx = tabs.indexOf(document.activeElement);
  if (idx < 0 || !tabs.length) return;
  event.preventDefault();
  const nextIdx =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? tabs.length - 1
        : (idx + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  const nextTab = tabs[nextIdx];
  state.radarCategoryFilter = nextTab.getAttribute('data-radar-cat') || 'all';
  if (state.editorialRadar) renderEditorialRadar(state.editorialRadar);
  const refreshed = editorialRadarCategories.querySelector(`[data-radar-cat="${state.radarCategoryFilter}"]`);
  refreshed?.focus?.();
  refreshed?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', container: 'nearest' });
});
editorialRadarRefreshBtn?.addEventListener('click', async () => {
  try {
    const data = await loadEditorialRadar({ refresh: true });
    const windowNote = Number(data.maxAgeDays || 0) > 0 ? ` ≤ ${data.maxAgeDays}d` : '';
    showToast(
      editorialDialogFeedback,
      `Radar actualizado (${data.opportunitiesCount || 0} señales${windowNote} · 100% IA & Tech · $0).`,
      'success',
    );
  } catch (err) {
    showToast(editorialDialogFeedback, err.message, 'error');
  }
});
editorialRadarExclusionForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const term = (editorialRadarExclusionInput?.value || '').trim().toLowerCase();
  if (!term) return;
  const current = Array.isArray(state.editorialRadar?.topicPolicy?.excludedTerms)
    ? state.editorialRadar.topicPolicy.excludedTerms
    : [];
  const next = [...new Set([...current, term])];
  try {
    await saveRadarExcludedTerms(next);
    if (editorialRadarExclusionInput) editorialRadarExclusionInput.value = '';
    showToast(editorialDialogFeedback, `Tema excluido del Radar: «${term}».`, 'success');
  } catch (err) {
    showToast(editorialDialogFeedback, err.message, 'error');
  }
});
editorialRadarExclusionsList?.addEventListener('click', async (event) => {
  const btn = event.target?.closest?.('[data-remove-exclusion]');
  if (!btn) return;
  const termToRemove = btn.getAttribute('data-remove-exclusion') || '';
  const current = Array.isArray(state.editorialRadar?.topicPolicy?.excludedTerms)
    ? state.editorialRadar.topicPolicy.excludedTerms
    : [];
  const next = current.filter((t) => t !== termToRemove);
  try {
    await saveRadarExcludedTerms(next);
    showToast(editorialDialogFeedback, `Exclusión removida: «${termToRemove}».`, 'success');
  } catch (err) {
    showToast(editorialDialogFeedback, err.message, 'error');
  }
});
let activeRadarInspectAbort = null;
let activeRadarInspectContext = null;

function findRadarItemByVideoId(videoId) {
  const list = Array.isArray(state.editorialRadar?.opportunities)
    ? state.editorialRadar.opportunities
    : Array.isArray(state.editorialRadar?.items)
      ? state.editorialRadar.items
      : [];
  return list.find((item) => item && item.videoId === videoId) || null;
}

function buildRadarInspectHeroHtml({ videoId, title, channelName, badgesHtml = '' }) {
  const thumbSrc = videoId ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg` : '';
  return `
    <div class="radar-inspect-hero">
      ${thumbSrc ? `<img class="radar-inspect-thumb" src="${thumbSrc}" alt="" loading="eager" decoding="async">` : ''}
      <div class="radar-inspect-hero-copy">
        <h2 class="radar-inspect-hero-title">${escapeHtml(title || videoId || 'Video de YouTube')}</h2>
        ${channelName ? `<p class="radar-inspect-hero-sub">${escapeHtml(channelName)}</p>` : ''}
        ${badgesHtml ? `<div class="radar-inspect-badges">${badgesHtml}</div>` : ''}
      </div>
    </div>
  `;
}

function setRadarInspectFooterState({ url = '', ready = false, loading = false }) {
  if (radarInspectYtLink) {
    if (url) {
      radarInspectYtLink.href = url;
      radarInspectYtLink.hidden = false;
    } else {
      radarInspectYtLink.hidden = true;
    }
  }
  if (radarInspectRefreshBtn) {
    radarInspectRefreshBtn.hidden = !ready;
    radarInspectRefreshBtn.disabled = loading;
  }
  if (radarInspectCopyBtn) {
    radarInspectCopyBtn.hidden = !ready;
    radarInspectCopyBtn.disabled = loading;
    radarInspectCopyBtn.textContent = 'Copiar resumen';
  }
  if (radarInspectCreateBtn) {
    radarInspectCreateBtn.hidden = !ready;
    radarInspectCreateBtn.disabled = loading;
  }
}

function renderRadarInspectListSection(label, items, { fullWidth = false } = {}) {
  const clean = Array.isArray(items) ? items.map((s) => String(s || '').trim()).filter(Boolean) : [];
  if (!clean.length) return '';
  return `
    <section class="radar-inspect-section${fullWidth ? ' is-full' : ''}">
      <span class="radar-inspect-section-label">${escapeHtml(label)}</span>
      <ul class="radar-inspect-list">
        ${clean.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}
      </ul>
    </section>
  `;
}

function buildRadarInspectCopyText(ctx) {
  const a = ctx?.data?.analysis || {};
  const angles = a.suggestedAnglesByLength || {};
  const angleLines = [
    angles.short1to2m ? `- 1-2 min: ${angles.short1to2m}` : '',
    angles.mid3to5m ? `- 3-5 min: ${angles.mid3to5m}` : '',
    angles.long6plus ? `- 6+ min: ${angles.long6plus}` : '',
  ].filter(Boolean);
  const lines = [
    `# ${a.videoTitleSummary || ctx?.title || ctx?.videoId || 'Resumen de video'}`,
    ctx?.videoId ? `videoId: ${ctx.videoId}` : '',
    ctx?.url ? `Fuente: ${ctx.url}` : '',
    ctx?.channelName ? `Canal: ${ctx.channelName}` : '',
    a.coreTakeawayInPlainSpanish ? `\n## Resumen\n${a.coreTakeawayInPlainSpanish}` : '',
    a.coreThesis && a.coreThesis !== a.coreTakeawayInPlainSpanish ? `\n## Tesis del video\n${a.coreThesis}` : '',
    a.hookStrategy ? `\n## Apertura del video\n${a.hookStrategy}` : '',
    (a.keyClaimsAndData || []).length ? `\n## Datos y afirmaciones clave\n- ${a.keyClaimsAndData.join('\n- ')}` : '',
    (a.visualEvidenceShown || []).length ? `\n## Qué se ve en pantalla\n- ${a.visualEvidenceShown.join('\n- ')}` : '',
    (a.gapsAndWeaknesses || []).length ? `\n## Dudas y limitaciones\n- ${a.gapsAndWeaknesses.join('\n- ')}` : '',
    (a.primarySourcesToVerify || []).length ? `\n## Fuentes primarias por verificar\n- ${a.primarySourcesToVerify.join('\n- ')}` : '',
    (a.technicalTerms || []).length ? `\n## Términos técnicos\n${a.technicalTerms.join(', ')}` : '',
    (a.technicalNoiseToDrop || []).length ? `\n## Detalles según el público\n- ${a.technicalNoiseToDrop.join('\n- ')}` : '',
    a.suggestedSpanishAngle ? `\n## Enfoque opcional\n${a.suggestedSpanishAngle}` : '',
    angleLines.length ? `\n## Otras posibilidades según la duración\n${angleLines.join('\n')}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

async function openRadarVideoInspectModal(
  videoId,
  { refresh = false, title = '', channelName = '', url = '', triggerBtn = null } = {},
) {
  if (!videoId) return;
  const matched = findRadarItemByVideoId(videoId);
  const resolvedTitle = String(title || matched?.title || videoId).trim();
  const resolvedChannel = String(channelName || matched?.channelName || '').trim();
  const resolvedUrl = String(url || matched?.url || `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`).trim();

  if (activeRadarInspectAbort) {
    try { activeRadarInspectAbort.abort(); } catch {}
    activeRadarInspectAbort = null;
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  activeRadarInspectAbort = controller;
  activeRadarInspectContext = {
    videoId,
    title: resolvedTitle,
    channelName: resolvedChannel,
    url: resolvedUrl,
    data: null,
  };

  if (radarInspectModalTitle) {
    radarInspectModalTitle.textContent = resolvedTitle;
  }
  setRadarInspectFooterState({ url: resolvedUrl, ready: false, loading: true });
  if (radarInspectModalBody) {
    radarInspectModalBody.innerHTML = `
      ${buildRadarInspectHeroHtml({
        videoId,
        title: resolvedTitle,
        channelName: resolvedChannel,
        badgesHtml: `<span class="meta-tag">${refresh ? 'Re-analizando sin caché' : 'Consultando Gemini'}</span>`,
      })}
      <div class="radar-inspect-loading" role="status" aria-live="polite">
        <span class="radar-inspect-spinner" aria-hidden="true"></span>
        <div class="radar-inspect-loading-copy">
          <strong>Analizando imagen y sonido del video en YouTube...</strong>
          <span>La primera inspección tarda unos 10–25 s con Gemini Multimodal. El resultado se guarda en caché local durante 7 días.</span>
        </div>
      </div>
    `;
  }

  if (radarInspectDialog && !radarInspectDialog.open) {
    if (typeof radarInspectDialog.showModal === 'function') {
      radarInspectDialog.showModal();
    } else {
      radarInspectDialog.open = true;
    }
  }

  const prevLbl = triggerBtn ? triggerBtn.textContent : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Analizando...';
  }

  try {
    const fetchOpts = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ videoId, url: resolvedUrl, refresh: Boolean(refresh) }),
    };
    if (controller?.signal) fetchOpts.signal = controller.signal;

    const res = await fetch('/api/fabrica/editorial/inspect-video', fetchOpts);
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'Error al analizar video en Gemini.');
    if (activeRadarInspectAbort !== controller) return;

    const a = data.analysis || {};
    const dedup = data.dedup || null;
    const pillarMeta = a.suggestedPillar ? getRadarPillarMeta(a.suggestedPillar) : null;
    const langTag = String(a.detectedLanguage || '').trim().toUpperCase();
    const dedupBadge =
      dedup?.verdict === 'clear'
        ? '<span class="meta-tag is-ok">✓ Tema inédito</span>'
        : dedup?.verdict
          ? `<span class="meta-tag is-warn">⚠ ${escapeHtml(dedup.recommendation || 'Revisar solapamiento')}</span>`
          : '';

    const badgesHtml = [
      `<span class="meta-tag is-ok">${escapeHtml(data.model || 'Gemini')}${data.fromCache ? ' · caché 7d' : ''}</span>`,
      langTag ? `<span class="meta-tag">${escapeHtml(langTag)}</span>` : '',
      pillarMeta ? `<span class="meta-tag">${escapeHtml(pillarMeta.chipName)}</span>` : '',
      dedupBadge,
    ]
      .filter(Boolean)
      .join('');

    activeRadarInspectContext = {
      videoId,
      title: resolvedTitle,
      channelName: resolvedChannel,
      url: data.url || resolvedUrl,
      data,
    };

    if (radarInspectModalTitle) {
      radarInspectModalTitle.textContent = a.videoTitleSummary || resolvedTitle;
    }
    if (radarInspectModalBody) {
      radarInspectModalBody.innerHTML = `
        ${buildRadarInspectHeroHtml({
          videoId,
          title: a.videoTitleSummary || resolvedTitle,
          channelName: resolvedChannel ? `${resolvedChannel} · Original: ${resolvedTitle}` : resolvedTitle,
          badgesHtml,
        })}
        ${a.suggestedSpanishAngle ? `
          <section class="radar-inspect-angle">
            <span class="radar-inspect-section-label">✦ Ángulo sugerido en español para Ciro</span>
            <p>${escapeHtml(a.suggestedSpanishAngle)}</p>
          </section>
        ` : ''}
        <div class="radar-inspect-grid">
          <section class="radar-inspect-section">
            <span class="radar-inspect-section-label">${a.coreThesis ? 'Tesis del video' : 'Resumen'}</span>
            <p>${escapeHtml(a.coreThesis || a.coreTakeawayInPlainSpanish || '—')}</p>
          </section>
          <section class="radar-inspect-section">
            <span class="radar-inspect-section-label">Apertura del video</span>
            <p>${escapeHtml(a.hookStrategy || '—')}</p>
          </section>
          ${renderRadarInspectListSection('Datos y afirmaciones clave', a.keyClaimsAndData)}
          ${renderRadarInspectListSection('Qué se ve en pantalla', a.visualEvidenceShown)}
          ${renderRadarInspectListSection('Dudas y limitaciones', a.gapsAndWeaknesses)}
          ${renderRadarInspectListSection('Fuentes primarias por verificar', a.primarySourcesToVerify)}
          ${(a.technicalTerms || []).length ? `
            <section class="radar-inspect-section is-full">
              <span class="radar-inspect-section-label">Términos técnicos reales</span>
              <div class="research-chips-row">
                ${a.technicalTerms.map((t) => `<span class="meta-tag">${escapeHtml(t)}</span>`).join('')}
              </div>
            </section>
          ` : ''}
        </div>
      `;
    }
    setRadarInspectFooterState({ url: data.url || resolvedUrl, ready: true, loading: false });
  } catch (err) {
    if (err?.name === 'AbortError' || activeRadarInspectAbort !== controller) return;
    const msg = String(err?.message || 'Error al analizar video en Gemini.');
    const needsKey = /GEMINI_API_KEY|api key/i.test(msg);
    if (radarInspectModalBody) {
      radarInspectModalBody.innerHTML = `
        ${buildRadarInspectHeroHtml({
          videoId,
          title: resolvedTitle,
          channelName: resolvedChannel,
          badgesHtml: '<span class="meta-tag is-warn">No se pudo completar</span>',
        })}
        <div class="radar-inspect-error" role="alert">
          <strong>No se pudo resumir este video con Gemini.</strong>
          <span>${escapeHtml(msg)}</span>
          <div class="radar-inspect-error-actions">
            <button type="button" class="btn btn-secondary btn-xs" data-radar-inspect-retry>Reintentar</button>
            ${needsKey ? '<button type="button" class="btn btn-primary btn-xs" data-radar-inspect-open-apis>Configurar Gemini API</button>' : ''}
          </div>
        </div>
      `;
    }
    setRadarInspectFooterState({ url: resolvedUrl, ready: false, loading: false });
  } finally {
    if (activeRadarInspectAbort === controller) {
      activeRadarInspectAbort = null;
    }
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = prevLbl || 'Resumir video';
    }
  }
}

closeRadarInspectBtn?.addEventListener('click', () => radarInspectDialog?.close?.());
radarInspectDoneBtn?.addEventListener('click', () => radarInspectDialog?.close?.());
radarInspectDialog?.addEventListener('close', () => {
  if (activeRadarInspectAbort) {
    try { activeRadarInspectAbort.abort(); } catch {}
    activeRadarInspectAbort = null;
  }
});
radarInspectRefreshBtn?.addEventListener('click', () => {
  if (!activeRadarInspectContext?.videoId) return;
  openRadarVideoInspectModal(activeRadarInspectContext.videoId, {
    refresh: true,
    title: activeRadarInspectContext.title,
    channelName: activeRadarInspectContext.channelName,
    url: activeRadarInspectContext.url,
  });
});
radarInspectCopyBtn?.addEventListener('click', async () => {
  if (!activeRadarInspectContext?.data) return;
  try {
    await navigator.clipboard?.writeText?.(buildRadarInspectCopyText(activeRadarInspectContext));
    radarInspectCopyBtn.textContent = '✓ Copiado';
    setTimeout(() => {
      if (radarInspectCopyBtn) radarInspectCopyBtn.textContent = 'Copiar resumen';
    }, 1500);
  } catch {}
});
radarInspectCreateBtn?.addEventListener('click', () => {
  if (!activeRadarInspectContext) return;
  const ctx = activeRadarInspectContext;
  const a = ctx.data?.analysis || {};
  const suggestedTitle = String(a.videoTitleSummary || ctx.title || '').trim().slice(0, 72);
  const suggestedDesc = a.suggestedSpanishAngle
    ? `Enfoque opcional — ${a.suggestedSpanishAngle}`
    : String(a.coreTakeawayInPlainSpanish || a.coreThesis || '').trim();
  radarInspectDialog?.close?.();
  openProjectModalForCreate(suggestedTitle, {
    sourceUrl: ctx.url || '',
    channelName: ctx.channelName || '',
    description: suggestedDesc,
  });
});
radarInspectModalBody?.addEventListener('click', (event) => {
  if (event.target?.closest?.('[data-radar-inspect-retry]') && activeRadarInspectContext?.videoId) {
    openRadarVideoInspectModal(activeRadarInspectContext.videoId, {
      refresh: false,
      title: activeRadarInspectContext.title,
      channelName: activeRadarInspectContext.channelName,
      url: activeRadarInspectContext.url,
    });
    return;
  }
  if (event.target?.closest?.('[data-radar-inspect-open-apis]')) {
    radarInspectDialog?.close?.();
    setHomeView('settings', { settingsSection: 'apis' });
  }
});

editorialRadarList?.addEventListener('click', async (event) => {
  const drillBtn = event.target?.closest?.('[data-radar-drill-pillar]');
  if (drillBtn) {
    state.radarCategoryFilter = drillBtn.getAttribute('data-radar-drill-pillar') || 'all';
    if (state.editorialRadar) renderEditorialRadar(state.editorialRadar);
    return;
  }
  const createBtn = event.target?.closest?.('[data-radar-create]');
  if (createBtn) {
    const title = createBtn.getAttribute('data-radar-create') || '';
    const sourceUrl = createBtn.getAttribute('data-radar-url') || '';
    const channelName = createBtn.getAttribute('data-radar-channel') || '';
    openProjectModalForCreate(title.slice(0, 72), { sourceUrl, channelName });
    return;
  }
  const inspectBtn = event.target?.closest?.('[data-radar-inspect]');
  if (inspectBtn) {
    const videoId = inspectBtn.getAttribute('data-radar-inspect') || '';
    if (!videoId) return;
    await openRadarVideoInspectModal(videoId, {
      title: inspectBtn.getAttribute('data-radar-title') || '',
      url: inspectBtn.getAttribute('data-radar-url') || '',
      channelName: inspectBtn.getAttribute('data-radar-channel') || '',
      triggerBtn: inspectBtn,
    });
    return;
  }
  const btn = event.target?.closest?.('[data-radar-copy]');
  if (!btn) return;
  const prompt = btn.getAttribute('data-radar-copy') || '';
  if (!prompt) return;
  try {
    await navigator.clipboard?.writeText?.(prompt);
    const prev = btn.textContent;
    btn.textContent = '✓ Copiado';
    setTimeout(() => { btn.textContent = prev; }, 1400);
  } catch {}
});
editorialSyncBtn?.addEventListener('click', async () => {
  editorialSyncBtn.disabled = true;
  try {
    const syncRes = await fetch('/api/fabrica/editorial/sync', { method: 'POST' });
    const syncData = await syncRes.json();
    if (!syncRes.ok) throw new Error(syncData?.error?.message || 'Error al sincronizar historial.');
    await loadEditorialCatalog({ sync: false });
    showToast(
      editorialDialogFeedback,
      `Historial sincronizado (${syncData.totalTopics || 0} temas · +${syncData.added || 0} nuevos).`,
      'success',
    );
  } catch (err) {
    showToast(editorialDialogFeedback, err.message, 'error');
  } finally {
    editorialSyncBtn.disabled = false;
  }
});
editorialSaveStyleBtn?.addEventListener('click', async () => {
  if (!editorialStyleTextarea) return;
  const styleProfile = editorialStyleTextarea.value.trim() + '\n';
  editorialSaveStyleBtn.disabled = true;
  try {
    const res = await fetch('/api/fabrica/editorial/style', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ styleProfile }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'No se pudo guardar style-profile.md.');
    if (state.editorialCatalog) state.editorialCatalog.styleProfile = styleProfile;
    showToast(editorialDialogFeedback, 'Personalidad guardada para los próximos guiones de Ciro.', 'success');
  } catch (err) {
    showToast(editorialDialogFeedback, err.message, 'error');
  } finally {
    editorialSaveStyleBtn.disabled = false;
  }
});

// ============================================================================
// INICIALIZACIÓN DE LA APLICACIÓN
// ============================================================================
async function initStudioApp() {
  syncThemeControlsUi();
  syncDefaultViewControlUi();
  try {
    const res = await fetch('/api/config');
    const data = await res.json();

    state.hasSavedConsent = Boolean(data.latestConsent?.base64);
    if (Array.isArray(data.localVoices)) state.localVoices = data.localVoices;
    if (Array.isArray(data.projects)) state.projects = data.projects;

    renderVoiceCards();
    renderProjectsHome();
    loadHomeEditorialPulse();
  } catch {
    renderProjectsHome();
  }
}

initStudioApp();
