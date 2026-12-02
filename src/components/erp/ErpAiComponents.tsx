'use client';

import { ErpCombobox } from './ErpCombobox';
import React, { useEffect, useState } from 'react';
import { useErp } from '@/lib/erp/context';
import { compute14DayScheduleRadar } from '@/lib/erp/kssMapping';
import {
  aiGenerateOkdRiskBriefing,
  clearGeminiConfig,
  DEFAULT_GEMINI_CONFIG,
  isGeminiConfigured,
  loadGeminiConfig,
  readLocalGeminiConfig,
  resolveGeminiEndpoints,
  saveGeminiConfig,
  testGeminiConnection,
  type AiBriefingItem,
  type AiOkdBriefingResult,
  type GeminiAiConfig,
  type GeminiConnectionTestResult,
  type GeminiModelId,
} from '@/lib/erp/geminiClient';
import { resolveAiBriefingTargetTab } from '@/lib/erp/routing';
import { ErpIcon, fmtEur, isMissingOriginalOver3Days } from './ErpIcons';

const AI_CONFIG_EVENT = 'arteks-gemini-config-updated';

export function useGeminiAiConfig() {
  const { uid } = useErp();
  const [config, setConfig] = useState<GeminiAiConfig>(() => readLocalGeminiConfig());
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    void loadGeminiConfig(uid).then((cfg) => {
      if (active) {
        setConfig(cfg);
        setLoaded(true);
      }
    });
    const onUpdated = () => {
      setConfig(readLocalGeminiConfig());
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(AI_CONFIG_EVENT, onUpdated);
    }
    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener(AI_CONFIG_EVENT, onUpdated);
      }
    };
  }, [uid]);

  const updateConfig = async (next: GeminiAiConfig) => {
    const saved = await saveGeminiConfig(uid, next);
    setConfig(saved);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(AI_CONFIG_EVENT));
    }
    return saved;
  };

  const resetConfig = async () => {
    await clearGeminiConfig(uid);
    const empty = { ...DEFAULT_GEMINI_CONFIG };
    setConfig(empty);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(AI_CONFIG_EVENT));
    }
  };

  return {
    config,
    loaded,
    isConfigured: isGeminiConfigured(config),
    updateConfig,
    resetConfig,
  };
}

/* ============================================================================
 * 1. SYSTEM SETTINGS PANEL: ИЗКУСТВЕН ИНТЕЛЕКТ (GEMINI API)
 * ========================================================================== */
export function GeminiAiSettingsPanel() {
  const { showToast } = useErp();
  const { config, isConfigured, updateConfig, resetConfig } = useGeminiAiConfig();

  const [apiKey, setApiKey] = useState(config.apiKey);
  const [model, setModel] = useState<GeminiModelId>(config.model);
  const [enabled, setEnabled] = useState<boolean>(config.enabled);
  const [customEndpoint, setCustomEndpoint] = useState<string>(config.customEndpoint || '');
  const [showKey, setShowKey] = useState<boolean>(false);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [testing, setTesting] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<GeminiConnectionTestResult | null>(null);

  useEffect(() => {
    setApiKey(config.apiKey);
    setModel(config.model);
    setEnabled(config.enabled);
    setCustomEndpoint(config.customEndpoint || '');
  }, [config.apiKey, config.model, config.enabled, config.customEndpoint]);

  const previewEndpoints = resolveGeminiEndpoints({
    apiKey: apiKey.trim(),
    model,
    enabled,
    customEndpoint,
  });

  const handleSave = async () => {
    setSaving(true);
    try {
      await updateConfig({
        apiKey: apiKey.trim(),
        model,
        enabled,
        customEndpoint: customEndpoint.trim(),
      });
      setTestResult(null);
      showToast('Конфигурацията за Gemini AI е запазена сигурно.', 'ok');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    const candidate: GeminiAiConfig = {
      apiKey: apiKey.trim(),
      model,
      enabled: true,
      customEndpoint: customEndpoint.trim(),
    };
    if (!candidate.apiKey) {
      showToast('Въведете API ключ преди тест на връзката.', 'warn');
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testGeminiConnection(candidate);
      setTestResult(res);
      if (res.ok) {
        showToast(`Успешна връзка с ${res.model} (${res.latencyMs} ms).`, 'ok');
      } else {
        showToast(res.error || 'Неуспешен тест на връзката с Gemini.', 'err');
      }
    } finally {
      setTesting(false);
    }
  };

  const handleClear = async () => {
    await resetConfig();
    setApiKey('');
    setCustomEndpoint('');
    setTestResult(null);
    showToast('API ключът за Gemini AI е изчистен.', 'ok');
  };

  return (
    <div
      className="panel"
      style={{
        border: '1.5px solid #2d77b4',
        background: '#ffffff',
      }}
    >
      <div className="panel-head" style={{ background: '#f0f6fc', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="panel-title" style={{ color: '#0f294a' }}>
              Изкуствен интелект (Gemini API)
            </span>
            <span className={`badge ${isConfigured ? 'green' : 'amber'}`}>
              {isConfigured ? 'Активен' : 'Неконфигуриран'}
            </span>
            {customEndpoint.trim().length > 0 ? (
              <span className="badge blue">Gemini API · Персонализиран ендпойнт</span>
            ) : apiKey.trim().startsWith('AQ.') ? (
              <span className="badge blue">Google Cloud / Vertex Express ключ</span>
            ) : null}
          </div>
          <div style={{ fontSize: 12, color: '#475569', marginTop: 2 }}>
            Защитена конфигурация само за текущия профил. AI винаги генерира редактируема чернова и изисква потвърждение от оператор преди запис.
          </div>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? 'Скрий разширени' : 'Разширени настройки'}
        </button>
      </div>

      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="erp-doc-field-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
          <div className="erp-doc-field" style={{ gridColumn: 'span 2' }}>
            <label>Gemini API ключ (съхранява се защитено в профила, без запис в кода)</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Поставете Вашия AIza... или AQ.... ключ"
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                className="btn btn-sm"
                style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                onClick={() => setShowKey((s) => !s)}
              >
                {showKey ? 'Скрий' : 'Покажи'}
              </button>
            </div>
          </div>

          <div className="erp-doc-field">
            <label>AI модел</label>
            <ErpCombobox
              value={model}
              onChange={(e) => setModel(e.target.value as GeminiModelId)}
            >
              <option value="gemini-flash-latest">gemini-flash-latest (Препоръчан · Стабилен)</option>
              <option value="gemini-2.5-flash">gemini-2.5-flash (Бърз · Мултимодален)</option>
              <option value="gemini-2.5-pro">gemini-2.5-pro (Разширен анализ)</option>
            </ErpCombobox>
          </div>
        </div>

        <label className="erp-doc-checkbox-row" style={{ maxWidth: 520 }}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          <span>
            Активирай AI асистента за сканирани фактури, оферти/договори, непознати КСС позиции и ОКД брифинг
          </span>
        </label>

        {showAdvanced && (
          <div className="erp-doc-field">
            <label>Персонализиран ендпойнт (по избор, поддържа шаблона {'{model}'})</label>
            <input
              value={customEndpoint}
              onChange={(e) => setCustomEndpoint(e.target.value)}
              placeholder={previewEndpoints[0]?.url}
            />
            <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
              Автоматичен маршрут за ключа: <code>{previewEndpoints[0]?.label}</code> (хедър <code>x-goog-api-key</code>)
            </div>
          </div>
        )}

        {testResult && (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 7,
              background: testResult.ok ? '#f0fdf4' : '#fef2f2',
              border: `1px solid ${testResult.ok ? '#86efac' : '#fca5a5'}`,
              fontSize: 12.5,
              color: testResult.ok ? '#166534' : '#991b1b',
            }}
          >
            {testResult.ok ? (
              <div>
                <strong>Успешна връзка ({testResult.latencyMs} ms)</strong> · Модел: <strong>{testResult.model}</strong> ·{' '}
                {testResult.endpointLabel}. {testResult.replyText}
              </div>
            ) : (
              <div>
                <strong>Неуспешен тест ({testResult.latencyMs} ms):</strong> {testResult.error}
              </div>
            )}
          </div>
        )}

        <div className="erp-form-actions" style={{ justifyContent: 'space-between', marginTop: 2 }}>
          <button
            type="button"
            className="btn btn-danger-outline btn-sm"
            disabled={saving || testing || (!apiKey && !isConfigured)}
            onClick={() => void handleClear()}
          >
            Изчисти ключа
          </button>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={testing || !apiKey.trim()}
              onClick={() => void handleTest()}
            >
              {testing ? 'Тестване...' : 'Тест на връзката'}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              <ErpIcon name="check" size={14} />
              <span>{saving ? 'Запис...' : 'Запази конфигурацията'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 2. OKD / CEO AI RISK BRIEFING & SAVINGS ANALYSIS PANEL
 * ========================================================================== */
export function OkdAiBriefingPanel({ compact = false }: { compact?: boolean }) {
  const { state, selectedSiteId, canSeePrices, navigateByTarget, setDrawer, showToast } = useErp();
  const { config, isConfigured } = useGeminiAiConfig();

  const [loading, setLoading] = useState(false);
  const [briefing, setBriefing] = useState<AiOkdBriefingResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleOpenBriefingItem = (item: AiBriefingItem) => {
    const safeTab = resolveAiBriefingTargetTab(
      item.targetTab,
      `${item.title} ${item.actionLabel || ''} ${item.detail}`
    );
    navigateByTarget(safeTab);
    if (compact) setDrawer(null);
  };

  const runBriefing = async () => {
    if (!isConfigured) {
      setErrorMsg('Конфигурирайте Gemini API ключ в „Системни настройки“, за да стартирате AI брифинга.');
      return;
    }
    setLoading(true);
    setErrorMsg(null);

    try {
      const scopeMatch = (siteId?: string) =>
        selectedSiteId === 'all' || selectedSiteId === 'WH-CS' || !siteId || siteId === selectedSiteId;

      const scopedKss = state.kssLimits.filter((k) => !k.archived && scopeMatch(k.siteId));
      const warnPct = state.settings.kssWarnThresholdPct || 85;
      const redKss = scopedKss.filter((k) => k.limitQty > 0 && (k.consumedQty / k.limitQty) * 100 >= 100);
      const yellowKss = scopedKss.filter((k) => {
        if (k.limitQty <= 0) return false;
        const p = (k.consumedQty / k.limitQty) * 100;
        return p >= warnPct && p < 100;
      });

      const blockedInvoices = state.invoices.filter(
        (i) => !i.archived && i.threeWayMatch.status === 'mismatch_hold'
      );
      const unapprovedBank = state.bankBatches.flatMap((b) =>
        b.rows.filter(
          (r) =>
            r.alarmType === 'unapproved_paid' ||
            r.alarmType === 'UNAPPROVED_PAYMENT_DETECTED' ||
            r.alarmType === 'double_payment'
        )
      );
      const bufferStock = state.inventory.filter((b) => b.warehouseId === 'WH-BUF' && b.qty > 0);
      const bufferEur = bufferStock.reduce((s, b) => {
        const m = state.materials.find((x) => x.id === b.materialId);
        return s + b.qty * (m?.unitPriceEur || 0);
      }, 0);
      const todayIso = new Date().toISOString().slice(0, 10);
      const radarSites = state.sites.filter((s) => !s.archived && scopeMatch(s.id));
      const radar = radarSites.flatMap((s) =>
        compute14DayScheduleRadar(state, s.id, todayIso, state.settings.radarHorizonDays || 14)
      );
      const openClaims = state.claims.filter((c) => c.status === 'pending' && scopeMatch(c.siteId));
      const missingOriginals = state.invoices.filter(
        (i) => !i.archived && !i.physicalOriginalReceived && isMissingOriginalOver3Days(i.issuedAt)
      );
      const concreteRisks = state.concreteBatches.filter(
        (b) => b.status === 'risk' && scopeMatch(b.siteId)
      );

      const topIssues: string[] = [];
      blockedInvoices.slice(0, 3).forEach((i) =>
        topIssues.push(`Задържана фактура ${i.number}: ${fmtEur(i.totalAmountEur)} (разлика ${fmtEur(i.threeWayMatch.varianceEur)})`)
      );
      unapprovedBank.slice(0, 2).forEach((r) =>
        topIssues.push(`Неодобрено банково плащане ${r.bankRef}: ${fmtEur(r.amountEur)} към ${r.counterparty}`)
      );
      redKss.slice(0, 2).forEach((k) =>
        topIssues.push(`Превишен КСС лимит ${k.kssCode} (${k.categoryName})`)
      );
      concreteRisks.slice(0, 2).forEach((b) =>
        topIssues.push(`Отклонение бетон ${b.batchCode} (${b.grade}): план ${b.tripleVerify.ptoPlannedM3} м³ срещу доставени ${b.tripleVerify.sitePumpM3} м³`)
      );

      const siteLabel =
        selectedSiteId === 'all'
          ? 'Всички строителни обекти'
          : state.sites.find((s) => s.id === selectedSiteId)?.name || selectedSiteId;

      const res = await aiGenerateOkdRiskBriefing({
        config,
        summary: {
          siteScopeLabel: siteLabel,
          redKssCount: redKss.length,
          yellowKssCount: yellowKss.length,
          blockedInvoicesCount: blockedInvoices.length,
          blockedInvoicesTotalEur: Number(blockedInvoices.reduce((s, i) => s + i.totalAmountEur, 0).toFixed(2)),
          unapprovedBankPaymentsCount: unapprovedBank.length,
          unapprovedBankTotalEur: Number(unapprovedBank.reduce((s, r) => s + r.amountEur, 0).toFixed(2)),
          freeBufferTotalEur: Number(bufferEur.toFixed(2)),
          freeBufferItemsCount: bufferStock.length,
          radar14dItemsCount: radar.length,
          openClaimsCount: openClaims.length,
          openClaimsTotalEur: Number(openClaims.reduce((s, c) => s + c.amountEur, 0).toFixed(2)),
          missingOriginalsOver3DaysCount: missingOriginals.length,
          concreteRiskBatchesCount: concreteRisks.length,
          topIssues,
        },
      });

      setBriefing(res);
      showToast(`AI брифингът е изготвен с ${res.model}.`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Грешка при генериране на AI брифинг.';
      setErrorMsg(msg);
      showToast(msg, 'err');
    } finally {
      setLoading(false);
    }
  };

  return (
    <section
      className="panel"
      style={{
        border: '1.5px solid #93c5fd',
        background: '#ffffff',
        marginBottom: compact ? 0 : 14,
      }}
    >
      <div
        className="panel-head"
        style={{ background: '#f0f6fc', flexWrap: 'wrap', gap: 10 }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="panel-title" style={{ color: '#0f294a' }}>
              AI Оперативен брифинг и Анализ на риска (ОКД)
            </span>
            <span className={`badge ${isConfigured ? 'blue' : 'amber'}`}>
              {isConfigured ? config.model : 'Изисква Gemini ключ'}
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>
            Синтез на КСС рискове, блокирани фактури, банкови аларми и възможности за икономия от Свободния буфер (само препоръки, без автоматични действия)
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {!isConfigured && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                navigateByTarget('adm_settings');
                if (compact) setDrawer(null);
              }}
            >
              Настрой Gemini API
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={loading}
            onClick={() => void runBriefing()}
          >
            <ErpIcon name="chart" size={14} />
            <span>
              {loading
                ? 'Анализиране с Gemini...'
                : briefing
                  ? 'Обнови AI Брифинга'
                  : 'AI Брифинг и анализ на риска'}
            </span>
          </button>
        </div>
      </div>

      {(errorMsg || briefing) && (
        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {errorMsg && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 7,
                background: '#fffbeb',
                border: '1px solid #fcd34d',
                color: '#92400e',
                fontSize: 12.5,
              }}
            >
              {errorMsg}
            </div>
          )}

          {briefing && (
            <>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 10,
                  padding: '10px 14px',
                  borderRadius: 8,
                  background: '#f8fafc',
                  border: '1px solid #dbe4ef',
                }}
              >
                <div>
                  <div style={{ fontWeight: 800, fontSize: 14, color: '#0f294a' }}>
                    {briefing.headline}
                  </div>
                  <div style={{ fontSize: 11.5, color: '#64748b' }}>
                    Изготвен: {briefing.generatedAt.slice(0, 16).replace('T', ' ')} · Модел: {briefing.model}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 11, color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>
                    Сума под риск
                  </div>
                  <div style={{ fontSize: 18, fontWeight: 800, color: '#dc2626' }}>
                    {canSeePrices ? fmtEur(briefing.totalAmountAtRiskEur) : 'Скрита сума'}
                  </div>
                </div>
              </div>

              <div className="grid-3" style={{ gap: 12 }}>
                {/* 1. Critical Risks */}
                <div className="panel" style={{ padding: 12, borderTop: '3px solid #dc2626' }}>
                  <div style={{ fontSize: 12, fontWeight: 800, color: '#991b1b', marginBottom: 8 }}>
                    1. Критични рискове ({briefing.criticalRisks.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {briefing.criticalRisks.length === 0 ? (
                      <div style={{ fontSize: 12, color: '#64748b' }}>Няма критични рискове.</div>
                    ) : (
                      briefing.criticalRisks.map((item, idx) => (
                        <div key={idx} style={{ padding: 8, background: '#fef2f2', borderRadius: 6, fontSize: 12 }}>
                          <div style={{ fontWeight: 700, color: '#0f294a' }}>{item.title}</div>
                          <div style={{ color: '#475569', marginTop: 2 }}>{item.detail}</div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6, gap: 6 }}>
                            {item.amountEur !== undefined && item.amountEur > 0 ? (
                              <strong style={{ color: '#dc2626' }}>
                                {canSeePrices ? fmtEur(item.amountEur) : '***'}
                              </strong>
                            ) : (
                              <span />
                            )}
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => handleOpenBriefingItem(item)}
                            >
                              {item.actionLabel || 'Преглед'}
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* 2. Savings Opportunities */}
                <div className="panel" style={{ padding: 12, borderTop: '3px solid #16a34a' }}>
                  <div style={{ fontSize: 12, fontWeight: 800, color: '#166534', marginBottom: 8 }}>
                    2. Възможности за икономия ({briefing.savingsOpportunities.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {briefing.savingsOpportunities.length === 0 ? (
                      <div style={{ fontSize: 12, color: '#64748b' }}>Няма нови предложения за икономия.</div>
                    ) : (
                      briefing.savingsOpportunities.map((item, idx) => (
                        <div key={idx} style={{ padding: 8, background: '#f0fdf4', borderRadius: 6, fontSize: 12 }}>
                          <div style={{ fontWeight: 700, color: '#0f294a' }}>{item.title}</div>
                          <div style={{ color: '#475569', marginTop: 2 }}>{item.detail}</div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6, gap: 6 }}>
                            {item.amountEur !== undefined && item.amountEur > 0 ? (
                              <strong style={{ color: '#15803d' }}>
                                +{canSeePrices ? fmtEur(item.amountEur) : '***'}
                              </strong>
                            ) : (
                              <span />
                            )}
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => handleOpenBriefingItem(item)}
                            >
                              {item.actionLabel || 'Отвори'}
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* 3. Priority Actions Today */}
                <div className="panel" style={{ padding: 12, borderTop: '3px solid #2d77b4' }}>
                  <div style={{ fontSize: 12, fontWeight: 800, color: '#1e3a5f', marginBottom: 8 }}>
                    3. Приоритетни действия за днес ({briefing.priorityActions.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {briefing.priorityActions.length === 0 ? (
                      <div style={{ fontSize: 12, color: '#64748b' }}>Няма неотложни действия.</div>
                    ) : (
                      briefing.priorityActions.map((item, idx) => (
                        <div key={idx} style={{ padding: 8, background: '#eff6ff', borderRadius: 6, fontSize: 12 }}>
                          <div style={{ fontWeight: 700, color: '#0f294a' }}>{item.title}</div>
                          <div style={{ color: '#475569', marginTop: 2 }}>{item.detail}</div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6, gap: 6 }}>
                            <span className="badge slate">{item.ownerRole || 'ОКД'}</span>
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() => handleOpenBriefingItem(item)}
                            >
                              {item.actionLabel || 'Отвори за проверка'}
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
