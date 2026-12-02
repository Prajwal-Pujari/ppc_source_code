import React, { useState, useEffect, useMemo } from 'react';
import {
  Plus, Pencil, Trash2, ChevronDown, ChevronRight,
  X, Search, Copy, ShieldCheck, Flag, CheckCircle2,
  Package, Wrench, Layers, SlidersHorizontal, Columns2,
  FileCheck2, AlertTriangle
} from 'lucide-react';
import {
  pieceQuestionSetsApi,
  type PieceQuestionSet,
  type PieceQuestion,
  type PieceType,
  type CreatePieceQuestionSetPayload
} from '@/api/pieceQuestionSets.api';
import { pqcApi } from '@/api/pqc.api';
import { getOperationMasters } from '@/api/operation-master.api';
import { getGaugeMasters } from '@/api/gauge-master.api';
import type { OperationMaster, GaugeMaster } from '@/types/domain.types';
import toast from 'react-hot-toast';
import { useQuery } from '@tanstack/react-query';

type SectionLayout = 'SPLIT' | 'FIRST_ONLY' | 'LAST_ONLY';

export default function PieceQuestionSetMasterPage() {
  const [questionSets, setQuestionSets] = useState<PieceQuestionSet[]>([]);
  const [operations, setOperations] = useState<OperationMaster[]>([]);
  const [gaugeMasters, setGaugeMasters] = useState<GaugeMaster[]>([]);
  const [loading, setLoading] = useState(true);
  const [layoutMode, setLayoutMode] = useState<SectionLayout>('SPLIT');
  const [search, setSearch] = useState('');
  const [partFilter, setPartFilter] = useState<string>('ALL');
  const [expandedSetIds, setExpandedSetIds] = useState<Set<string>>(new Set());

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingSet, setEditingSet] = useState<Partial<PieceQuestionSet> | null>(null);
  const [selectedOpId, setSelectedOpId] = useState<string>('');
  const [selectedGaugeId, setSelectedGaugeId] = useState<string>('');
  const [saving, setSaving] = useState(false);

  // In-process sets for "Copy from In-Process" functionality
  const { data: inProcessSetsData } = useQuery({
    queryKey: ['pqc-in-process-sets'],
    queryFn: () => pqcApi.getAllQuestionSets(),
  });
  const inProcessSets = inProcessSetsData?.data || [];

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    try {
      setLoading(true);
      const [qsRes, opsRes, gmRes] = await Promise.all([
        pieceQuestionSetsApi.getAll(),
        getOperationMasters({ size: 1000, isActive: true }),
        getGaugeMasters({ size: 1000, isActive: true }),
      ]);
      setQuestionSets(qsRes.data || []);
      setOperations(opsRes.data?.content || opsRes.data || []);
      setGaugeMasters(gmRes.data?.content || gmRes.data || []);
    } catch (err: any) {
      toast.error('Failed to load piece question sets');
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const toggleExpandSet = (id: string) => {
    setExpandedSetIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Filtered sets split cleanly into two independent sections
  const matchesFilter = (qs: PieceQuestionSet) => {
    if (partFilter !== 'ALL') {
      if (partFilter === 'GLOBAL' && qs.gaugeMaster) return false;
      if (partFilter !== 'GLOBAL' && qs.gaugeMaster?.id !== partFilter) return false;
    }
    if (!search.trim()) return true;
    const term = search.toLowerCase();
    return (
      (qs.name || '').toLowerCase().includes(term) ||
      (qs.operationMaster?.operationName || '').toLowerCase().includes(term) ||
      (qs.operationMaster?.operationCode || '').toLowerCase().includes(term) ||
      (qs.gaugeMaster?.gaugeTypeName || '').toLowerCase().includes(term) ||
      (qs.gaugeMaster?.categoryCode || '').toLowerCase().includes(term)
    );
  };

  const firstPieceSets = useMemo(
    () => questionSets.filter((qs) => (qs.pieceType === 'FIRST_PIECE' || qs.pieceType === 'BOTH') && matchesFilter(qs)),
    [questionSets, search, partFilter]
  );

  const lastPieceSets = useMemo(
    () => questionSets.filter((qs) => (qs.pieceType === 'LAST_PIECE' || qs.pieceType === 'BOTH') && matchesFilter(qs)),
    [questionSets, search, partFilter]
  );

  const coveredOpsCount = useMemo(() => {
    const ids = new Set<string>();
    questionSets.forEach((qs) => {
      if (qs.operationMaster?.id) ids.add(qs.operationMaster.id);
    });
    return ids.size;
  }, [questionSets]);

  // Modal Handlers
  const handleOpenCreate = (defaultType: PieceType, op?: OperationMaster) => {
    const opId = op ? op.id : (operations[0]?.id || '');
    setSelectedOpId(opId);
    setSelectedGaugeId(partFilter !== 'ALL' && partFilter !== 'GLOBAL' ? partFilter : '');
    setEditingSet({
      name: op ? `${op.operationName} — ${defaultType === 'FIRST_PIECE' ? '1st Piece Setup' : 'Last Piece Closure'}` : '',
      pieceType: defaultType,
      questions: [
        {
          sequenceOrder: 1,
          questionText: '',
          questionType: 'PASS_FAIL',
          isCritical: true,
          checkingMethod: 'Visual / Instrument',
          expectedAnswer: 'PASS',
        },
      ],
    });
    setIsModalOpen(true);
  };

  const handleOpenEdit = (set: PieceQuestionSet) => {
    setSelectedOpId(set.operationMaster.id);
    setSelectedGaugeId(set.gaugeMaster?.id || '');
    setEditingSet({
      ...set,
      questions: (set.questions || []).map((q, i) => ({
        ...q,
        sequenceOrder: i + 1,
      })),
    });
    setIsModalOpen(true);
  };

  const handleDelete = async (id: string, name: string) => {
    if (!window.confirm(`Delete checklist "${name}"?`)) return;
    try {
      await pieceQuestionSetsApi.delete(id);
      toast.success('Checklist deleted');
      fetchData();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to delete checklist');
    }
  };

  const handleAddQuestion = () => {
    if (!editingSet) return;
    const questions = editingSet.questions || [];
    setEditingSet({
      ...editingSet,
      questions: [
        ...questions,
        {
          sequenceOrder: questions.length + 1,
          questionText: '',
          questionType: 'PASS_FAIL',
          isCritical: false,
          checkingMethod: 'Visual / Instrument',
          expectedAnswer: 'PASS',
        },
      ],
    });
  };

  const handleUpdateQuestion = (index: number, field: keyof PieceQuestion, value: any) => {
    if (!editingSet) return;
    const questions = [...(editingSet.questions || [])];
    questions[index] = { ...questions[index], [field]: value };
    setEditingSet({ ...editingSet, questions });
  };

  const handleRemoveQuestion = (index: number) => {
    if (!editingSet) return;
    const questions = (editingSet.questions || []).filter((_, i) => i !== index);
    setEditingSet({
      ...editingSet,
      questions: questions.map((q, i) => ({ ...q, sequenceOrder: i + 1 })),
    });
  };

  const handleCopyFromInProcess = () => {
    if (!selectedOpId) {
      toast.error('Please select an operation first');
      return;
    }
    const match = inProcessSets.find((s: any) => s.operationMaster?.id === selectedOpId);
    if (!match || !match.questions || match.questions.length === 0) {
      toast.error('No in-process checklist found for this operation');
      return;
    }
    const copiedQuestions: PieceQuestion[] = match.questions.map((q: any, i: number) => ({
      sequenceOrder: i + 1,
      questionText: q.questionText,
      questionType: q.questionType,
      expectedAnswer: q.expectedAnswer,
      unit: q.unit,
      minValue: q.minValue,
      maxValue: q.maxValue,
      choices: q.choices,
      isCritical: q.isCritical || false,
      checkingMethod: q.checkingMethod || 'Instrument',
    }));
    setEditingSet((prev) => ({ ...prev, questions: copiedQuestions }));
    toast.success(`Copied ${copiedQuestions.length} parameters from in-process checklist`);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSet?.name?.trim()) {
      toast.error('Please enter a checklist name');
      return;
    }
    if (!selectedOpId) {
      toast.error('Please select an operation');
      return;
    }
    if (!editingSet.questions || editingSet.questions.length === 0) {
      toast.error('Please add at least one parameter');
      return;
    }

    const payload: CreatePieceQuestionSetPayload = {
      name: editingSet.name.trim(),
      pieceType: editingSet.pieceType || 'FIRST_PIECE',
      operationMasterId: selectedOpId,
      gaugeMasterId: selectedGaugeId || null,
      questions: editingSet.questions.map((q, i) => ({
        ...q,
        sequenceOrder: i + 1,
      })),
    };

    try {
      setSaving(true);
      if (editingSet.id) {
        await pieceQuestionSetsApi.update(editingSet.id, payload);
        toast.success('Checklist updated');
      } else {
        await pieceQuestionSetsApi.create(payload);
        toast.success('Checklist created');
      }
      setIsModalOpen(false);
      setEditingSet(null);
      fetchData();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to save checklist');
    } finally {
      setSaving(false);
    }
  };

  const renderChecklistSection = ({
    type,
    sectionNumber,
    title,
    gateLabel,
    subtitle,
    accentColor,
    accentBg,
    accentBorder,
    icon: Icon,
    sets,
  }: {
    type: 'FIRST_PIECE' | 'LAST_PIECE';
    sectionNumber: string;
    title: string;
    gateLabel: string;
    subtitle: string;
    accentColor: string;
    accentBg: string;
    accentBorder: string;
    icon: any;
    sets: PieceQuestionSet[];
  }) => (
    <section
      style={{
        background: '#FFFFFF',
        borderRadius: 14,
        border: '1px solid var(--silk, #E8E2D9)',
        borderTop: `4px solid ${accentColor}`,
        boxShadow: '0 4px 20px rgba(28, 26, 24, 0.04)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        minHeight: 420,
      }}
    >
      {/* Section Header */}
      <div
        style={{
          padding: '20px 22px 16px',
          background: 'linear-gradient(180deg, var(--bone-white, #FAF8F5) 0%, #FFFFFF 100%)',
          borderBottom: '1px solid var(--silk, #E8E2D9)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 10,
              background: accentBg,
              border: `1px solid ${accentBorder}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: accentColor,
              flexShrink: 0,
            }}
          >
            <Icon size={20} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                style={{
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: '0.1em',
                  color: accentColor,
                  background: accentBg,
                  border: `1px solid ${accentBorder}`,
                  padding: '2px 7px',
                  borderRadius: 4,
                  textTransform: 'uppercase',
                }}
              >
                {sectionNumber} · {gateLabel}
              </span>
              <span
                style={{
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: 11,
                  fontWeight: 700,
                  color: 'var(--slate, #4A4540)',
                }}
              >
                {sets.length} {sets.length === 1 ? 'Set' : 'Sets'}
              </span>
            </div>
            <h2 style={{ fontSize: 17, fontWeight: 800, color: 'var(--charcoal, #1C1A18)', margin: '6px 0 2px', letterSpacing: '-0.01em' }}>
              {title}
            </h2>
            <p style={{ fontSize: 12, color: 'var(--ash, #8C857D)', margin: 0 }}>{subtitle}</p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => handleOpenCreate(type)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '8px 14px',
            borderRadius: 8,
            fontSize: 12,
            fontWeight: 700,
            cursor: 'pointer',
            background: accentColor,
            color: '#FFFFFF',
            border: 'none',
            boxShadow: '0 2px 6px rgba(28, 26, 24, 0.12)',
            whiteSpace: 'nowrap',
          }}
        >
          <Plus size={14} />
          {type === 'FIRST_PIECE' ? 'Add 1st Piece Set' : 'Add Last Piece Set'}
        </button>
      </div>

      {/* Section Cards Body */}
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10, flex: 1, background: 'var(--bone-white, #FAF8F5)' }}>
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--ash, #8C857D)', fontSize: 13 }}>
            Loading checklists...
          </div>
        ) : sets.length === 0 ? (
          <div
            style={{
              padding: '44px 20px',
              textAlign: 'center',
              background: '#FFFFFF',
              borderRadius: 10,
              border: '1px dashed var(--stone, #C8C2B8)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <FileCheck2 size={28} style={{ color: 'var(--stone, #C8C2B8)' }} />
            <div>
              <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: 'var(--charcoal, #1C1A18)' }}>
                No {type === 'FIRST_PIECE' ? 'First Piece' : 'Last Piece'} checklists yet
              </p>
              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--ash, #8C857D)' }}>
                Create a dedicated template for this gate or adjust your search filter.
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleOpenCreate(type)}
              style={{
                marginTop: 4,
                padding: '6px 14px',
                borderRadius: 6,
                border: `1px solid ${accentBorder}`,
                background: accentBg,
                color: accentColor,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Create First Template
            </button>
          </div>
        ) : (
          sets.map((qs) => {
            const isExpanded = expandedSetIds.has(qs.id!);
            const isUniversal = qs.pieceType === 'BOTH';
            const qCount = qs.questions?.length || 0;
            const critCount = (qs.questions || []).filter((q) => q.isCritical).length;

            return (
              <div
                key={`${type}-${qs.id}`}
                style={{
                  background: '#FFFFFF',
                  borderRadius: 10,
                  border: '1px solid var(--silk, #E8E2D9)',
                  overflow: 'hidden',
                  transition: 'box-shadow 0.15s ease',
                  boxShadow: isExpanded ? '0 4px 14px rgba(28,26,24,0.06)' : '0 1px 2px rgba(28,26,24,0.02)',
                }}
              >
                <div
                  onClick={() => toggleExpandSet(qs.id!)}
                  style={{
                    padding: '14px 16px',
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', minWidth: 0, flex: 1 }}>
                    <div style={{ marginTop: 2, color: 'var(--ash, #8C857D)' }}>
                      {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--charcoal, #1C1A18)' }}>
                          {qs.name}
                        </span>
                        {isUniversal && (
                          <span
                            style={{
                              fontFamily: "'JetBrains Mono', monospace",
                              fontSize: 9,
                              fontWeight: 700,
                              padding: '2px 6px',
                              borderRadius: 4,
                              background: '#ECFDF5',
                              color: '#047857',
                              border: '1px solid #A7F3D0',
                              textTransform: 'uppercase',
                            }}
                          >
                            Shared (1st & Last)
                          </span>
                        )}
                      </div>

                      {/* Metadata chips */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 7 }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: 11,
                            fontWeight: 600,
                            padding: '2px 8px',
                            borderRadius: 5,
                            background: 'var(--linen, #EEE9E1)',
                            color: 'var(--charcoal, #1C1A18)',
                          }}
                        >
                          <Wrench size={11} style={{ color: 'var(--copper-bronze, #8B6914)' }} />
                          {qs.operationMaster?.operationName}
                          {qs.operationMaster?.operationCode ? ` (${qs.operationMaster.operationCode})` : ''}
                        </span>

                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: 11,
                            fontWeight: 600,
                            padding: '2px 8px',
                            borderRadius: 5,
                            background: qs.gaugeMaster ? 'rgba(139,105,20,0.08)' : 'var(--bone-white, #FAF8F5)',
                            color: qs.gaugeMaster ? 'var(--copper-dark, #6F5100)' : 'var(--ash, #8C857D)',
                            border: '1px solid var(--silk, #E8E2D9)',
                          }}
                        >
                          <Package size={11} />
                          {qs.gaugeMaster ? qs.gaugeMaster.gaugeTypeName : 'All Parts'}
                        </span>

                        <span
                          style={{
                            fontFamily: "'JetBrains Mono', monospace",
                            fontSize: 11,
                            color: 'var(--slate, #4A4540)',
                            fontWeight: 600,
                          }}
                        >
                          {qCount} {qCount === 1 ? 'Check' : 'Checks'}
                          {critCount > 0 ? ` · ${critCount} Critical` : ''}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Card Actions */}
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(qs)}
                      style={{
                        padding: '6px 10px',
                        borderRadius: 6,
                        border: '1px solid var(--silk, #E8E2D9)',
                        background: 'var(--bone-white, #FAF8F5)',
                        color: 'var(--charcoal, #1C1A18)',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      <Pencil size={12} />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(qs.id!, qs.name)}
                      title="Delete Checklist"
                      style={{
                        padding: '6px 8px',
                        borderRadius: 6,
                        border: '1px solid rgba(185,28,28,0.25)',
                        background: '#FEF2F2',
                        color: '#B91C1C',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                {/* Expanded Parameter Preview */}
                {isExpanded && (
                  <div
                    style={{
                      borderTop: '1px solid var(--silk, #E8E2D9)',
                      background: 'var(--bone-white, #FAF8F5)',
                      padding: '12px 16px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    {(qs.questions || []).length === 0 ? (
                      <div style={{ fontSize: 12, color: 'var(--ash, #8C857D)', fontStyle: 'italic' }}>
                        No parameters defined yet.
                      </div>
                    ) : (
                      (qs.questions || []).map((q, idx) => (
                        <div
                          key={q.id || idx}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 10,
                            padding: '8px 10px',
                            background: '#FFFFFF',
                            borderRadius: 6,
                            border: '1px solid var(--silk, #E8E2D9)',
                            fontSize: 12,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <span
                              style={{
                                fontFamily: "'JetBrains Mono', monospace",
                                fontSize: 10,
                                fontWeight: 700,
                                color: accentColor,
                                minWidth: 22,
                              }}
                            >
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                            <span style={{ fontWeight: 600, color: 'var(--charcoal, #1C1A18)' }}>
                              {q.questionText}
                            </span>
                            {q.isCritical && (
                              <span
                                style={{
                                  fontSize: 9,
                                  fontWeight: 700,
                                  padding: '1px 5px',
                                  borderRadius: 3,
                                  background: '#FEE2E2',
                                  color: '#B91C1C',
                                  textTransform: 'uppercase',
                                }}
                              >
                                Critical
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                            {q.questionType === 'NUMERIC' && (q.minValue != null || q.maxValue != null) && (
                              <span
                                style={{
                                  fontFamily: "'JetBrains Mono', monospace",
                                  fontSize: 11,
                                  fontWeight: 700,
                                  color: 'var(--copper-dark, #6F5100)',
                                  background: 'var(--linen, #EEE9E1)',
                                  padding: '2px 7px',
                                  borderRadius: 4,
                                }}
                              >
                                {q.minValue ?? '-'} to {q.maxValue ?? '-'} {q.unit || ''}
                              </span>
                            )}
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 600,
                                color: 'var(--ash, #8C857D)',
                                fontFamily: "'JetBrains Mono', monospace",
                              }}
                            >
                              {q.checkingMethod || q.questionType}
                            </span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );

  return (
    <div style={{ maxWidth: 1440, margin: '0 auto', padding: '24px 24px 48px', display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Editorial Top Header */}
      <div
        style={{
          background: '#FFFFFF',
          borderRadius: 14,
          border: '1px solid var(--silk, #E8E2D9)',
          padding: '22px 26px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 18,
          boxShadow: '0 2px 12px rgba(28, 26, 24, 0.03)',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                color: 'var(--copper-bronze, #8B6914)',
                background: 'rgba(139, 105, 20, 0.1)',
                padding: '3px 10px',
                borderRadius: 20,
              }}
            >
              <ShieldCheck size={12} /> Quality Gate Templates
            </span>
          </div>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: 'var(--charcoal, #1C1A18)', margin: 0, letterSpacing: '-0.02em' }}>
            First Piece & Last Piece Checklists
          </h1>
          <p style={{ fontSize: 13, color: 'var(--ash, #8C857D)', margin: '4px 0 0' }}>
            Configure independent pre-production setup checks and post-production batch closure checks per operation and part.
          </p>
        </div>

        {/* Live Architectural KPI Strip */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {[
            { label: '1st Piece Sets', value: firstPieceSets.length, color: '#1E3A8A' },
            { label: 'Last Piece Sets', value: lastPieceSets.length, color: '#8B6914' },
            { label: 'Operations Covered', value: `${coveredOpsCount}/${operations.length}`, color: '#166534' },
          ].map((stat) => (
            <div
              key={stat.label}
              style={{
                padding: '10px 16px',
                borderRadius: 10,
                background: 'var(--bone-white, #FAF8F5)',
                border: '1px solid var(--silk, #E8E2D9)',
                minWidth: 118,
              }}
            >
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ash, #8C857D)' }}>
                {stat.label}
              </div>
              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 20, fontWeight: 800, color: stat.color, marginTop: 2 }}>
                {stat.value}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Control Toolbar: View Switcher + Part Filter + Search */}
      <div
        style={{
          background: '#FFFFFF',
          borderRadius: 12,
          border: '1px solid var(--silk, #E8E2D9)',
          padding: '12px 16px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        {/* Layout Switcher */}
        <div
          style={{
            display: 'flex',
            background: 'var(--linen, #EEE9E1)',
            padding: 3,
            borderRadius: 8,
            border: '1px solid var(--silk, #E8E2D9)',
            gap: 2,
          }}
        >
          {[
            { key: 'SPLIT', label: 'Split View (1st & Last)', icon: Columns2 },
            { key: 'FIRST_ONLY', label: '1st Piece Only', icon: ShieldCheck },
            { key: 'LAST_ONLY', label: 'Last Piece Only', icon: Flag },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = layoutMode === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setLayoutMode(tab.key as SectionLayout)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 14px',
                  borderRadius: 6,
                  border: 'none',
                  fontSize: 12,
                  fontWeight: active ? 700 : 500,
                  cursor: 'pointer',
                  background: active ? '#FFFFFF' : 'transparent',
                  color: active ? 'var(--charcoal, #1C1A18)' : 'var(--slate, #4A4540)',
                  boxShadow: active ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                }}
              >
                <Icon size={13} />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Right Filters */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <SlidersHorizontal size={13} style={{ color: 'var(--ash, #8C857D)' }} />
            <select
              value={partFilter}
              onChange={(e) => setPartFilter(e.target.value)}
              style={{
                height: 36,
                padding: '0 10px',
                borderRadius: 8,
                border: '1px solid var(--silk, #E8E2D9)',
                background: 'var(--bone-white, #FAF8F5)',
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--charcoal, #1C1A18)',
                outline: 'none',
              }}
            >
              <option value="ALL">All Parts</option>
              <option value="GLOBAL">Global (Operation-Wide)</option>
              {gaugeMasters.map((gm) => (
                <option key={gm.id} value={gm.id}>
                  {gm.gaugeTypeName} {gm.categoryCode ? `(${gm.categoryCode})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div style={{ position: 'relative', width: 260 }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ash, #8C857D)' }} />
            <input
              type="text"
              placeholder="Search checklist, operation, part..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{
                width: '100%',
                paddingLeft: 32,
                paddingRight: 10,
                height: 36,
                fontSize: 12,
                borderRadius: 8,
                border: '1px solid var(--silk, #E8E2D9)',
                background: 'var(--bone-white, #FAF8F5)',
                color: 'var(--charcoal, #1C1A18)',
                outline: 'none',
              }}
            />
          </div>
        </div>
      </div>

      {/* Dedicated Separate Sections: First Piece vs Last Piece */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: layoutMode === 'SPLIT' ? 'repeat(auto-fit, minmax(min(100%, 520px), 1fr))' : '1fr',
          gap: 22,
          alignItems: 'start',
        }}
      >
        {(layoutMode === 'SPLIT' || layoutMode === 'FIRST_ONLY') &&
          renderChecklistSection({
            type: 'FIRST_PIECE',
            sectionNumber: 'GATE 01',
            title: 'First Piece Inspection Checklists',
            gateLabel: 'Setup Approval',
            subtitle: 'Verified before full production starts to validate tooling, offsets, and first-off dimensions.',
            accentColor: '#1E3A8A',
            accentBg: '#EFF6FF',
            accentBorder: '#BFDBFE',
            icon: ShieldCheck,
            sets: firstPieceSets,
          })}

        {(layoutMode === 'SPLIT' || layoutMode === 'LAST_ONLY') &&
          renderChecklistSection({
            type: 'LAST_PIECE',
            sectionNumber: 'GATE 02',
            title: 'Last Piece Inspection Checklists',
            gateLabel: 'Batch Closure',
            subtitle: 'Verified at end-of-shift or batch completion to confirm zero tool wear drift across the run.',
            accentColor: '#8B6914',
            accentBg: 'rgba(139, 105, 20, 0.08)',
            accentBorder: 'rgba(139, 105, 20, 0.28)',
            icon: Flag,
            sets: lastPieceSets,
          })}
      </div>

      {/* Create / Edit Modal */}
      {isModalOpen && editingSet && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(28, 26, 24, 0.45)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: 20,
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: 14,
              width: '100%',
              maxWidth: 840,
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              border: '1px solid var(--silk, #E8E2D9)',
              boxShadow: '0 24px 48px rgba(28, 26, 24, 0.18)',
            }}
          >
            {/* Modal Header */}
            <div
              style={{
                padding: '18px 22px',
                borderBottom: '1px solid var(--silk, #E8E2D9)',
                background: 'var(--bone-white, #FAF8F5)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <div>
                <h3 style={{ fontSize: 16, fontWeight: 800, margin: 0, color: 'var(--charcoal, #1C1A18)' }}>
                  {editingSet.id ? 'Edit Piece Inspection Checklist' : 'New Piece Inspection Checklist'}
                </h3>
                <p style={{ fontSize: 12, color: 'var(--ash, #8C857D)', margin: '2px 0 0' }}>
                  Parameters configured here appear automatically during First Piece or Last Piece inspection.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ash, #8C857D)', padding: 4 }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Form */}
            <form onSubmit={handleSave} style={{ flex: 1, overflowY: 'auto', padding: 22, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 14 }}>
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--charcoal, #1C1A18)', display: 'block', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Gate Section *
                  </label>
                  <select
                    value={editingSet.pieceType || 'FIRST_PIECE'}
                    onChange={(e) => setEditingSet({ ...editingSet, pieceType: e.target.value as PieceType })}
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--silk, #E8E2D9)',
                      backgroundColor: '#FFFFFF',
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--charcoal, #1C1A18)',
                    }}
                  >
                    <option value="FIRST_PIECE">First Piece Inspection (Setup Gate)</option>
                    <option value="LAST_PIECE">Last Piece Inspection (Closure Gate)</option>
                    <option value="BOTH">Both Gates (Shared Template)</option>
                  </select>
                </div>

                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--charcoal, #1C1A18)', display: 'block', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Checklist Title *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. CNC Turning — First Piece Dimensional Check"
                    value={editingSet.name || ''}
                    onChange={(e) => setEditingSet({ ...editingSet, name: e.target.value })}
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--silk, #E8E2D9)',
                      backgroundColor: '#FFFFFF',
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--charcoal, #1C1A18)',
                    }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--charcoal, #1C1A18)', display: 'block', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Operation Master *
                  </label>
                  <select
                    value={selectedOpId}
                    onChange={(e) => setSelectedOpId(e.target.value)}
                    required
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--silk, #E8E2D9)',
                      backgroundColor: '#FFFFFF',
                      fontSize: 12,
                      color: 'var(--charcoal, #1C1A18)',
                    }}
                  >
                    <option value="">Select Operation</option>
                    {operations.map((op) => (
                      <option key={op.id} value={op.id}>
                        {op.operationName} ({op.operationCode})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--charcoal, #1C1A18)', display: 'block', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Part / Product Scope (Optional)
                  </label>
                  <select
                    value={selectedGaugeId}
                    onChange={(e) => setSelectedGaugeId(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--silk, #E8E2D9)',
                      backgroundColor: '#FFFFFF',
                      fontSize: 12,
                      color: 'var(--charcoal, #1C1A18)',
                    }}
                  >
                    <option value="">All Parts (Operation Global)</option>
                    {gaugeMasters.map((gm) => (
                      <option key={gm.id} value={gm.id}>
                        {gm.gaugeTypeName} {gm.categoryCode ? `(${gm.categoryCode})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Parameters Header */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingTop: 12,
                  borderTop: '1px solid var(--silk, #E8E2D9)',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div>
                  <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--charcoal, #1C1A18)' }}>
                    Inspection Parameters ({(editingSet.questions || []).length})
                  </span>
                  <p style={{ fontSize: 11, color: 'var(--ash, #8C857D)', margin: '2px 0 0' }}>
                    Specify dimensional tolerances, checking instruments, and critical flags.
                  </p>
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    onClick={handleCopyFromInProcess}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '6px 12px',
                      borderRadius: 6,
                      border: '1px solid var(--silk, #E8E2D9)',
                      backgroundColor: 'var(--bone-white, #FAF8F5)',
                      color: 'var(--charcoal, #1C1A18)',
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    <Copy size={12} />
                    Copy from In-Process
                  </button>
                  <button
                    type="button"
                    onClick={handleAddQuestion}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '6px 12px',
                      borderRadius: 6,
                      border: 'none',
                      backgroundColor: 'var(--copper-bronze, #8B6914)',
                      color: '#FFFFFF',
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <Plus size={13} />
                    Add Parameter
                  </button>
                </div>
              </div>

              {/* Parameters List */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {(editingSet.questions || []).map((q, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      border: '1px solid var(--silk, #E8E2D9)',
                      backgroundColor: 'var(--bone-white, #FAF8F5)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 800,
                          fontFamily: "'JetBrains Mono', monospace",
                          color: 'var(--copper-dark, #6F5100)',
                        }}
                      >
                        PARAM #{String(idx + 1).padStart(2, '0')}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveQuestion(idx)}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#B91C1C', padding: 2 }}
                        title="Remove Parameter"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
                      <input
                        type="text"
                        placeholder="Parameter description (e.g. Outer Diameter, Surface Finish)..."
                        required
                        value={q.questionText}
                        onChange={(e) => handleUpdateQuestion(idx, 'questionText', e.target.value)}
                        style={{
                          padding: '7px 10px',
                          borderRadius: 6,
                          border: '1px solid var(--silk, #E8E2D9)',
                          backgroundColor: '#FFFFFF',
                          fontSize: 12,
                          color: 'var(--charcoal, #1C1A18)',
                        }}
                      />
                      <select
                        value={q.questionType}
                        onChange={(e) => handleUpdateQuestion(idx, 'questionType', e.target.value)}
                        style={{
                          padding: '7px 10px',
                          borderRadius: 6,
                          border: '1px solid var(--silk, #E8E2D9)',
                          backgroundColor: '#FFFFFF',
                          fontSize: 11,
                          fontWeight: 600,
                          color: 'var(--charcoal, #1C1A18)',
                        }}
                      >
                        <option value="PASS_FAIL">Pass / Fail</option>
                        <option value="NUMERIC">Numeric (Min / Max Spec)</option>
                        <option value="TEXT">Text Observation</option>
                      </select>
                    </div>

                    {q.questionType === 'NUMERIC' && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                        <input
                          type="number"
                          step="any"
                          placeholder="Min Spec (e.g. 24.98)"
                          value={q.minValue != null ? q.minValue : ''}
                          onChange={(e) => handleUpdateQuestion(idx, 'minValue', e.target.value ? parseFloat(e.target.value) : undefined)}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 6,
                            border: '1px solid var(--silk, #E8E2D9)',
                            backgroundColor: '#FFFFFF',
                            fontSize: 11,
                            fontFamily: "'JetBrains Mono', monospace",
                          }}
                        />
                        <input
                          type="number"
                          step="any"
                          placeholder="Max Spec (e.g. 25.02)"
                          value={q.maxValue != null ? q.maxValue : ''}
                          onChange={(e) => handleUpdateQuestion(idx, 'maxValue', e.target.value ? parseFloat(e.target.value) : undefined)}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 6,
                            border: '1px solid var(--silk, #E8E2D9)',
                            backgroundColor: '#FFFFFF',
                            fontSize: 11,
                            fontFamily: "'JetBrains Mono', monospace",
                          }}
                        />
                        <input
                          type="text"
                          placeholder="Unit (mm, Ra, deg)"
                          value={q.unit || ''}
                          onChange={(e) => handleUpdateQuestion(idx, 'unit', e.target.value)}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 6,
                            border: '1px solid var(--silk, #E8E2D9)',
                            backgroundColor: '#FFFFFF',
                            fontSize: 11,
                          }}
                        />
                      </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10, alignItems: 'center' }}>
                      <input
                        type="text"
                        placeholder="Checking Method (e.g. Micrometer, Vernier, Bore Gauge)..."
                        value={q.checkingMethod || ''}
                        onChange={(e) => handleUpdateQuestion(idx, 'checkingMethod', e.target.value)}
                        style={{
                          padding: '6px 8px',
                          borderRadius: 6,
                          border: '1px solid var(--silk, #E8E2D9)',
                          backgroundColor: '#FFFFFF',
                          fontSize: 11,
                        }}
                      />
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 11, fontWeight: 600, color: 'var(--charcoal, #1C1A18)' }}>
                        <input
                          type="checkbox"
                          checked={Boolean(q.isCritical)}
                          onChange={(e) => handleUpdateQuestion(idx, 'isCritical', e.target.checked)}
                          style={{ accentColor: '#B91C1C' }}
                        />
                        <span>Critical Parameter</span>
                      </label>
                    </div>
                  </div>
                ))}
              </div>

              {/* Modal Footer */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: 10,
                  paddingTop: 14,
                  borderTop: '1px solid var(--silk, #E8E2D9)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: 8,
                    border: '1px solid var(--silk, #E8E2D9)',
                    backgroundColor: '#FFFFFF',
                    color: 'var(--charcoal, #1C1A18)',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  style={{
                    padding: '8px 20px',
                    borderRadius: 8,
                    border: 'none',
                    backgroundColor: 'var(--copper-bronze, #8B6914)',
                    color: '#FFFFFF',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: saving ? 'not-allowed' : 'pointer',
                  }}
                >
                  {saving ? 'Saving...' : 'Save Checklist'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
