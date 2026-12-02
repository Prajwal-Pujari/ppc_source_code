import React, { useState, useEffect, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { pqcApi } from '@/api/pqc.api';
import api from '@/lib/axios';
import { shiftsApi, type FactoryShift } from '@/api/shifts.api';
import { machinesApi, type MachineMaster } from '@/api/machines.api';
import { getMyTasks } from '@/api/analytics.api';
import { pieceQuestionSetsApi, type PieceQuestionSet } from '@/api/pieceQuestionSets.api';
import type { GaugeOperation, CompletionProgress } from '@/types/domain.types';
import { completeOperation } from '@/api/gauge-operations.api';
import { useNotificationStore } from '@/store/notificationStore';
import { useUiStore } from '@/store/uiStore';
import {
  ShieldCheck,
  Flag,
  Search,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock,
  Cpu,
  RotateCcw,
  Check,
  X,
  Building2,
  Package,
  Wrench,
  FileText,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Ruler,
  Layers
} from 'lucide-react';
import { toast } from 'react-hot-toast';

const REJECTION_REASONS = [
  'Dimensional OOT',
  'Surface Finish',
  'Tool Marks',
  'Material Defect',
  'Fixture / Setup Misalignment',
  'Visual / Burr Defect',
];

export default function FirstLastPieceInspectionPage() {
  const setPageTitle = useUiStore((s: any) => s.setPageTitle);
  useEffect(() => {
    setPageTitle('1st & Last Piece Inspection');
  }, [setPageTitle]);

  const queryClient = useQueryClient();
  const addNotification = useNotificationStore((s) => s.addNotification);

  // Mode: FIRST_PIECE vs LAST_PIECE
  const [inspectionMode, setInspectionMode] = useState<'FIRST_PIECE' | 'LAST_PIECE'>('FIRST_PIECE');

  // PO-First Directory State
  const [searchTerm, setSearchTerm] = useState('');
  const [expandedPoKey, setExpandedPoKey] = useState<string | null>(null);
  const [activeOpId, setActiveOpId] = useState<string | null>(null);

  // Shift & Machine
  const [shifts, setShifts] = useState<FactoryShift[]>([]);
  const [selectedShiftId, setSelectedShiftId] = useState<string | undefined>(undefined);
  const [machines, setMachines] = useState<MachineMaster[]>([]);
  const [selectedMachineId, setSelectedMachineId] = useState<string | undefined>(undefined);

  // Form State
  const [overallResult, setOverallResult] = useState<'PASS' | 'FAIL'>('PASS');
  const [rejectionReason, setRejectionReason] = useState<string>('Dimensional OOT');
  const [rejectionAction, setRejectionAction] = useState<'REWORK' | 'SCRAP'>('REWORK');
  const [remarks, setRemarks] = useState('');
  const [questionAnswers, setQuestionAnswers] = useState<Record<string, { status: 'PASS' | 'FAIL'; actualValue?: string; remarks?: string }>>({});

  // Fetch active shifts & machines
  useEffect(() => {
    shiftsApi.getAll().then((res) => {
      const activeShifts = (res.data || []).filter((s) => s.isActive !== false);
      setShifts(activeShifts);

      const now = new Date();
      const currentTimeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:00`;
      let matched: string | undefined;

      for (const shift of activeShifts) {
        let start = shift.startTime;
        let end = shift.endTime;
        if (Array.isArray(start)) start = `${String(start[0]).padStart(2, '0')}:${String(start[1]).padStart(2, '0')}:00`;
        if (Array.isArray(end)) end = `${String(end[0]).padStart(2, '0')}:${String(end[1]).padStart(2, '0')}:00`;

        const endsAtMidnight = end === '00:00:00' || end === '24:00:00';
        if (endsAtMidnight && currentTimeStr >= start) {
          matched = shift.id;
          break;
        } else if (start <= end && currentTimeStr >= start && currentTimeStr <= end) {
          matched = shift.id;
          break;
        } else if (start > end && (currentTimeStr >= start || currentTimeStr <= end)) {
          matched = shift.id;
          break;
        }
      }
      setSelectedShiftId(matched || activeShifts[0]?.id);
    }).catch(console.error);

    machinesApi.getAll().then((res) => {
      const list = res.data || [];
      setMachines(list);
      if (list.length > 0) setSelectedMachineId(list[0].id);
    }).catch(console.error);
  }, []);

  // Fetch active operations (excludes COMPLETED/SKIPPED ops & COMPLETED gauges)
  const { data: operations = [], isLoading: isOpsLoading } = useQuery({
    queryKey: ['piece-active-operations'],
    queryFn: async () => {
      let list: GaugeOperation[] = [];
      try {
        const res = await api.get('/gauge-operations', {
          params: { statuses: 'PENDING,QUEUED,IN_PROGRESS,REWORK' },
        });
        list = res.data?.data || res.data || [];
      } catch {
        const myRes = await getMyTasks();
        list = (myRes.data || []) as GaugeOperation[];
      }

      return (list || []).filter((op: any) => {
        const opCompleted = op.status === 'COMPLETED' || op.status === 'SKIPPED';
        const gaugeCompleted = op.gauge?.status === 'COMPLETED';
        return !opCompleted && !gaugeCompleted;
      });
    },
    refetchInterval: 10000,
  });

  // Group operations cleanly by Purchase Order -> Part (Gauge) -> Operation/Machine
  const poTree = useMemo(() => {
    const map: Record<string, {
      poKey: string;
      poNumber: string;
      workOrderNo?: string;
      customerName: string;
      priority?: string;
      partsMap: Record<string, {
        partKey: string;
        partName: string;
        serialNumber: string;
        nominalSize?: number;
        sizeUnit?: string;
        materialGrade?: string;
        batchQuantity?: number;
        operations: GaugeOperation[];
      }>;
      totalOps: number;
      inProgressOps: number;
    }> = {};

    for (const op of operations) {
      const gauge: any = op.gauge || {};
      const po: any = gauge.purchaseOrder || {};
      const poNumber = po.poNumber || po.orderNumber || 'Unassigned PO';
      const poKey = po.id || poNumber;
      const customerName = po.customer?.name || po.customerName || 'Internal / Stock';
      const partName = gauge.gaugeMaster?.gaugeTypeName || gauge.gaugeTypeName || gauge.partName || 'Part';
      const serial = gauge.serialNumber || 'N/A';
      const partKey = gauge.id || `${partName}__${serial}`;

      if (!map[poKey]) {
        map[poKey] = {
          poKey,
          poNumber,
          workOrderNo: po.workOrderNo,
          customerName,
          priority: po.priority,
          partsMap: {},
          totalOps: 0,
          inProgressOps: 0,
        };
      }

      if (!map[poKey].partsMap[partKey]) {
        map[poKey].partsMap[partKey] = {
          partKey,
          partName,
          serialNumber: serial,
          nominalSize: gauge.nominalSize,
          sizeUnit: gauge.sizeUnit || 'mm',
          materialGrade: gauge.materialGrade,
          batchQuantity: gauge.batchQuantity,
          operations: [],
        };
      }

      map[poKey].partsMap[partKey].operations.push(op);
      map[poKey].totalOps++;
      if (op.status === 'IN_PROGRESS') map[poKey].inProgressOps++;
    }

    return Object.values(map)
      .map((po) => ({
        ...po,
        parts: Object.values(po.partsMap),
      }))
      .sort((a, b) => b.inProgressOps - a.inProgressOps || a.poNumber.localeCompare(b.poNumber));
  }, [operations]);

  // Filter PO tree by search
  const filteredPos = useMemo(() => {
    if (!searchTerm.trim()) return poTree;
    const term = searchTerm.toLowerCase();
    return poTree.filter((po) => {
      if (
        po.poNumber.toLowerCase().includes(term) ||
        po.customerName.toLowerCase().includes(term) ||
        (po.workOrderNo || '').toLowerCase().includes(term)
      ) {
        return true;
      }
      return po.parts.some(
        (p) =>
          p.partName.toLowerCase().includes(term) ||
          p.serialNumber.toLowerCase().includes(term) ||
          p.operations.some(
            (op) =>
              op.operationName.toLowerCase().includes(term) ||
              (op.machineMaster?.machineName || '').toLowerCase().includes(term)
          )
      );
    });
  }, [poTree, searchTerm]);

  // Auto-select first PO & Operation when list loads
  useEffect(() => {
    if (poTree.length > 0 && !activeOpId) {
      const firstPo = poTree[0];
      setExpandedPoKey(firstPo.poKey);
      const firstOp = firstPo.parts[0]?.operations[0];
      if (firstOp) setActiveOpId(firstOp.id);
    }
  }, [poTree, activeOpId]);

  const selectedOp = useMemo(
    () => operations.find((op) => op.id === activeOpId) || null,
    [operations, activeOpId]
  );

  // Auto-sync machine selector when operation changes
  useEffect(() => {
    if (selectedOp?.machineMaster?.id) {
      setSelectedMachineId(selectedOp.machineMaster.id);
    }
  }, [selectedOp]);

  // Fetch existing piece logs for selected gauge to show live 1st / Last status pills
  const selectedGaugeId = selectedOp?.gauge?.id;
  const { data: gaugePieceLogsRes } = useQuery({
    queryKey: ['piece-inspection-logs', selectedGaugeId],
    queryFn: () => pqcApi.getPieceInspections(undefined, selectedGaugeId),
    enabled: !!selectedGaugeId,
  });
  const opPieceLogs = useMemo(() => {
    const logs: any[] = gaugePieceLogsRes?.data || [];
    if (!selectedOp) return [];
    return logs.filter((l: any) => l.gaugeOperation?.id === selectedOp.id);
  }, [gaugePieceLogsRes, selectedOp]);

  const firstPieceLogged = opPieceLogs.some((l: any) => l.inspectionType === 'FIRST_PIECE');
  const lastPieceLogged = opPieceLogs.some((l: any) => l.inspectionType === 'LAST_PIECE');

  // Fetch cumulative progress for selected op
  const { data: progress, refetch: refetchProgress } = useQuery({
    queryKey: ['op-progress', activeOpId, selectedShiftId],
    queryFn: async () => {
      if (!activeOpId) return null;
      const res = await pqcApi.getCompletionProgress(activeOpId, selectedShiftId);
      return res.data as CompletionProgress;
    },
    enabled: !!activeOpId,
  });

  // Fetch Dedicated Piece Question Set for selected operation & active mode
  const opMasterId = (selectedOp as any)?.operationMaster?.id;
  const gaugeMasterId = (selectedOp?.gauge as any)?.gaugeMaster?.id;

  const { data: pieceQuestionSet, isLoading: isPieceQSetLoading } = useQuery({
    queryKey: ['piece-question-set', opMasterId, inspectionMode, gaugeMasterId],
    queryFn: async () => {
      if (!opMasterId) return null;
      const res = await pieceQuestionSetsApi.getByOperation(opMasterId, inspectionMode, gaugeMasterId);
      return res.data as PieceQuestionSet | null;
    },
    enabled: !!opMasterId,
  });

  const { data: fallbackInProcessSet, isLoading: isFallbackLoading } = useQuery({
    queryKey: ['fallback-pqc-set', opMasterId, gaugeMasterId],
    queryFn: async () => {
      if (!opMasterId) return null;
      const res = await pqcApi.getQuestionSetByOperation(opMasterId, gaugeMasterId);
      return res.data;
    },
    enabled: !!opMasterId && !pieceQuestionSet,
  });

  const activeQuestions = useMemo(() => {
    if (pieceQuestionSet?.questions && pieceQuestionSet.questions.length > 0) {
      return pieceQuestionSet.questions;
    }
    if (fallbackInProcessSet?.questions && fallbackInProcessSet.questions.length > 0) {
      return fallbackInProcessSet.questions;
    }
    return [];
  }, [pieceQuestionSet, fallbackInProcessSet]);

  const isQSetLoading = isPieceQSetLoading || (isFallbackLoading && !pieceQuestionSet);

  // Initialize answers on checklist change
  useEffect(() => {
    const initial: Record<string, { status: 'PASS' | 'FAIL'; actualValue?: string; remarks?: string }> = {};
    activeQuestions.forEach((q: any) => {
      initial[q.id!] = {
        status: 'PASS',
        actualValue: q.expectedAnswer || (q.minValue != null ? String(q.minValue) : ''),
        remarks: '',
      };
    });
    setQuestionAnswers(initial);
    setOverallResult('PASS');
  }, [activeQuestions, activeOpId, inspectionMode]);

  const handleResetForm = () => {
    setOverallResult('PASS');
    setRemarks('');
    const initial: Record<string, { status: 'PASS' | 'FAIL'; actualValue?: string; remarks?: string }> = {};
    activeQuestions.forEach((q: any) => {
      initial[q.id!] = {
        status: 'PASS',
        actualValue: q.expectedAnswer || (q.minValue != null ? String(q.minValue) : ''),
        remarks: '',
      };
    });
    setQuestionAnswers(initial);
  };

  const updateAnswer = (q: any, patch: Partial<{ status: 'PASS' | 'FAIL'; actualValue: string; remarks: string }>) => {
    setQuestionAnswers((prev) => {
      const current = prev[q.id!] || { status: 'PASS', actualValue: '', remarks: '' };
      const next = { ...current, ...patch };

      // Auto-evaluate numeric tolerances when actualValue changes
      if (patch.actualValue !== undefined && q.questionType === 'NUMERIC' && patch.actualValue.trim() !== '') {
        const num = parseFloat(patch.actualValue);
        if (!isNaN(num)) {
          const belowMin = q.minValue != null && num < Number(q.minValue);
          const aboveMax = q.maxValue != null && num > Number(q.maxValue);
          next.status = belowMin || aboveMax ? 'FAIL' : 'PASS';
        }
      }

      const updatedMap = { ...prev, [q.id!]: next };
      const anyFailed = Object.values(updatedMap).some((a) => a.status === 'FAIL');
      if (anyFailed) setOverallResult('FAIL');
      return updatedMap;
    });
  };

  // Submit Inspection Mutation
  const submitMutation = useMutation({
    mutationFn: async () => {
      if (!selectedOp) throw new Error('No operation selected');

      const isFailed = overallResult === 'FAIL';
      const answersArray = Object.entries(questionAnswers).map(([qId, ans]) => {
        const qDef: any = activeQuestions.find((q: any) => q.id === qId);
        return {
          questionId: qId,
          questionText: qDef?.questionText || '',
          questionType: qDef?.questionType || 'PASS_FAIL',
          expectedAnswer: qDef?.expectedAnswer,
          minValue: qDef?.minValue,
          maxValue: qDef?.maxValue,
          unit: qDef?.unit,
          checkingMethod: qDef?.checkingMethod || 'Visual',
          status: ans.status,
          actualValue: ans.actualValue,
          remarks: ans.remarks,
        };
      });

      const escReason = isFailed
        ? `${inspectionMode === 'FIRST_PIECE' ? 'First' : 'Last'} piece failed inspection: ${rejectionReason}`
        : undefined;

      const payload = {
        gaugeOperationId: selectedOp.id,
        shiftId: selectedShiftId,
        machineId: selectedMachineId,
        actualQty: 1,
        passedQty: isFailed ? 0 : 1,
        rejectedQty: isFailed ? 1 : 0,
        reworkQty: isFailed && rejectionAction === 'REWORK' ? 1 : 0,
        scrapQty: isFailed && rejectionAction === 'SCRAP' ? 1 : 0,
        rejectionReasons: isFailed ? [{ reason: rejectionReason, count: 1 }] : [],
        questionAnswers: answersArray,
        remarks,
        slotIndex: 0,
        inspectionType: inspectionMode,
        isEscalated: isFailed,
        escalationReason: escReason,
      };

      const res = await pqcApi.logInspection(payload);
      const progressRes = await pqcApi.getCompletionProgress(selectedOp.id, selectedShiftId);
      return { inspection: res, progress: progressRes.data };
    },
    onSuccess: (data) => {
      const label = inspectionMode === 'FIRST_PIECE' ? 'First Piece' : 'Last Piece';
      const prog = data?.progress;
      const wasAutoCompleted = prog && prog.plannedQty > 0 && prog.totalPassedQty >= prog.plannedQty;

      if (wasAutoCompleted) {
        toast.success(`Operation Completed: Target of ${prog.plannedQty} reached.`);
        addNotification('Operation Completed', `${selectedOp?.operationName} auto-completed (${prog.totalPassedQty}/${prog.plannedQty} passed).`, 'success');
        setActiveOpId(null);
      } else if (overallResult === 'PASS') {
        toast.success(`${label} inspection approved.`);
        addNotification(`${label} Inspection Passed`, `${label} inspection for ${selectedOp?.operationName} was approved.`, 'success');
      } else {
        toast.error(`${label} inspection recorded as FAILED. NC raised.`);
        addNotification(`${label} Inspection Failed`, `${label} failed: ${rejectionReason}.`, 'error');
      }

      handleResetForm();
      refetchProgress();
      queryClient.invalidateQueries({ queryKey: ['piece-active-operations'] });
      queryClient.invalidateQueries({ queryKey: ['active-operations'] });
      queryClient.invalidateQueries({ queryKey: ['piece-inspection-logs'] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || err?.message || 'Failed to submit inspection');
    },
  });

  // Close Operation Mutation
  const completeOpMutation = useMutation({
    mutationFn: async () => {
      if (!selectedOp) throw new Error('No operation selected');
      return completeOperation(selectedOp.id, {
        remarks: `Closed from Piece Inspection (${progress?.totalPassedQty || 0}/${progress?.plannedQty || selectedOp.allocatedQuantity || selectedOp.gauge?.batchQuantity || 0} passed)`,
      });
    },
    onSuccess: () => {
      toast.success(`Operation "${selectedOp?.operationName}" closed.`);
      setActiveOpId(null);
      handleResetForm();
      queryClient.invalidateQueries({ queryKey: ['piece-active-operations'] });
      queryClient.invalidateQueries({ queryKey: ['active-operations'] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || 'Failed to close operation');
    },
  });

  const selGauge: any = selectedOp?.gauge || {};
  const selPo: any = selGauge.purchaseOrder || {};
  const targetQty = progress?.plannedQty || selectedOp?.allocatedQuantity || selGauge.batchQuantity || 0;
  const passedQty = progress?.totalPassedQty || 0;
  const progressPct = targetQty > 0 ? Math.min(100, Math.round((passedQty / targetQty) * 100)) : 0;

  return (
    <div
      style={{
        display: 'flex',
        height: 'calc(100vh - var(--header-height, 60px) - 32px)',
        overflow: 'hidden',
        background: 'var(--bone-white, #FAF8F5)',
        borderRadius: 14,
        border: '1px solid var(--silk, #E8E2D9)',
        boxShadow: '0 4px 20px rgba(28, 26, 24, 0.04)',
      }}
    >
      {/* ─── LEFT RAIL: PO-FIRST QUEUE ─── */}
      <aside
        style={{
          width: 350,
          flexShrink: 0,
          background: '#FFFFFF',
          borderRight: '1px solid var(--silk, #E8E2D9)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Rail Header & Search */}
        <div style={{ padding: '16px 16px 12px', borderBottom: '1px solid var(--silk, #E8E2D9)', background: 'var(--bone-white, #FAF8F5)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--charcoal, #1C1A18)' }}>
              Purchase Orders ({filteredPos.length})
            </span>
            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, fontWeight: 700, color: 'var(--copper-bronze, #8B6914)' }}>
              {operations.length} Active Ops
            </span>
          </div>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ash, #8C857D)' }} />
            <input
              type="text"
              placeholder="Search PO #, customer, part, machine..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              style={{
                width: '100%',
                height: 36,
                paddingLeft: 32,
                paddingRight: 10,
                borderRadius: 8,
                border: '1px solid var(--silk, #E8E2D9)',
                background: '#FFFFFF',
                fontSize: 12,
                color: 'var(--charcoal, #1C1A18)',
                outline: 'none',
              }}
            />
          </div>
        </div>

        {/* PO Cards List */}
        <div style={{ flex: 1, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {isOpsLoading ? (
            <div style={{ padding: 36, textAlign: 'center', fontSize: 12, color: 'var(--ash, #8C857D)' }}>
              Loading purchase orders...
            </div>
          ) : filteredPos.length === 0 ? (
            <div style={{ padding: '44px 16px', textAlign: 'center', color: 'var(--ash, #8C857D)' }}>
              <CheckCircle2 size={30} style={{ color: '#166534', marginBottom: 8 }} />
              <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: 'var(--charcoal, #1C1A18)' }}>Queue Clear</p>
              <p style={{ margin: '4px 0 0', fontSize: 11 }}>No active operations match your search.</p>
            </div>
          ) : (
            filteredPos.map((po) => {
              const isExpanded = expandedPoKey === po.poKey || Boolean(searchTerm.trim());
              return (
                <div
                  key={po.poKey}
                  style={{
                    borderRadius: 10,
                    border: isExpanded ? '1px solid rgba(139, 105, 20, 0.35)' : '1px solid var(--silk, #E8E2D9)',
                    background: '#FFFFFF',
                    overflow: 'hidden',
                  }}
                >
                  {/* PO Header Row */}
                  <button
                    type="button"
                    onClick={() => setExpandedPoKey(expandedPoKey === po.poKey ? null : po.poKey)}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '11px 12px',
                      border: 'none',
                      background: isExpanded ? 'var(--bone-white, #FAF8F5)' : '#FFFFFF',
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <FileText size={13} style={{ color: 'var(--copper-bronze, #8B6914)', flexShrink: 0 }} />
                        <span
                          style={{
                            fontFamily: "'JetBrains Mono', monospace",
                            fontSize: 13,
                            fontWeight: 800,
                            color: 'var(--charcoal, #1C1A18)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {po.poNumber}
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--slate, #4A4540)', marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {po.customerName}
                      </div>
                      <div style={{ display: 'flex', gap: 8, marginTop: 4, fontSize: 10, color: 'var(--ash, #8C857D)', fontFamily: "'JetBrains Mono', monospace" }}>
                        <span>{po.parts.length} {po.parts.length === 1 ? 'Part' : 'Parts'}</span>
                        <span>·</span>
                        <span>{po.totalOps} Ops</span>
                      </div>
                    </div>
                    {isExpanded ? <ChevronDown size={15} style={{ color: 'var(--copper-bronze, #8B6914)' }} /> : <ChevronRight size={15} style={{ color: 'var(--ash, #8C857D)' }} />}
                  </button>

                  {/* Parts & Operations inside PO */}
                  {isExpanded && (
                    <div style={{ borderTop: '1px solid var(--silk, #E8E2D9)', padding: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {po.parts.map((part) => (
                        <div
                          key={part.partKey}
                          style={{
                            background: 'var(--bone-white, #FAF8F5)',
                            borderRadius: 8,
                            border: '1px solid var(--silk, #E8E2D9)',
                            padding: 8,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--charcoal, #1C1A18)', display: 'flex', alignItems: 'center', gap: 5 }}>
                                <Package size={12} style={{ color: 'var(--copper-bronze, #8B6914)', flexShrink: 0 }} />
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{part.partName}</span>
                              </div>
                              <div style={{ fontSize: 10, color: 'var(--ash, #8C857D)', fontFamily: "'JetBrains Mono', monospace", marginTop: 2 }}>
                                {part.serialNumber}{part.nominalSize ? ` · ${part.nominalSize} ${part.sizeUnit}` : ''}
                              </div>
                            </div>
                          </div>

                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {part.operations.map((op) => {
                              const isSelected = activeOpId === op.id;
                              const isInProg = op.status === 'IN_PROGRESS';
                              return (
                                <button
                                  key={op.id}
                                  type="button"
                                  onClick={() => setActiveOpId(op.id)}
                                  style={{
                                    width: '100%',
                                    textAlign: 'left',
                                    padding: '7px 9px',
                                    borderRadius: 6,
                                    border: isSelected ? '1.5px solid var(--copper-bronze, #8B6914)' : '1px solid var(--silk, #E8E2D9)',
                                    background: isSelected ? '#FFFFFF' : 'rgba(255,255,255,0.65)',
                                    boxShadow: isSelected ? '0 2px 6px rgba(139,105,20,0.12)' : 'none',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 4,
                                  }}
                                >
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                                    <span style={{ fontSize: 12, fontWeight: 700, color: isSelected ? 'var(--copper-dark, #6F5100)' : 'var(--charcoal, #1C1A18)' }}>
                                      #{op.sequenceOrder} {op.operationName}
                                    </span>
                                    <span
                                      style={{
                                        fontFamily: "'JetBrains Mono', monospace",
                                        fontSize: 9,
                                        fontWeight: 700,
                                        padding: '1px 5px',
                                        borderRadius: 4,
                                        background: isInProg ? 'rgba(198,139,47,0.16)' : 'var(--linen, #EEE9E1)',
                                        color: isInProg ? '#92400E' : 'var(--slate, #4A4540)',
                                      }}
                                    >
                                      {op.status.replace('_', ' ')}
                                    </span>
                                  </div>

                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    {op.machineMaster?.machineName && (
                                      <span
                                        style={{
                                          fontSize: 10,
                                          fontWeight: 700,
                                          padding: '1px 6px',
                                          borderRadius: 4,
                                          background: '#EFF6FF',
                                          color: '#1E40AF',
                                          border: '1px solid #BFDBFE',
                                        }}
                                      >
                                        {op.machineMaster.machineName}
                                      </span>
                                    )}
                                    {(op.allocatedQuantity || part.batchQuantity) && (
                                      <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, color: 'var(--ash, #8C857D)' }}>
                                        Qty: {op.allocatedQuantity || part.batchQuantity} pcs
                                      </span>
                                    )}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* ─── RIGHT WORKSPACE: PART DOSSIER + GUIDED PIECE INSPECTION ─── */}
      <main style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {!selectedOp ? (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--ash, #8C857D)', gap: 10 }}>
            <ClipboardCheck size={42} style={{ color: 'var(--stone, #C8C2B8)' }} />
            <p style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--charcoal, #1C1A18)' }}>
              Select a Purchase Order Operation
            </p>
            <p style={{ margin: 0, fontSize: 12 }}>
              Choose any PO and operation from the left panel to begin First Piece or Last Piece verification.
            </p>
          </div>
        ) : (
          <>
            {/* Top Mode & Session Bar */}
            <div
              style={{
                padding: '14px 24px',
                background: '#FFFFFF',
                borderBottom: '1px solid var(--silk, #E8E2D9)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12,
              }}
            >
              {/* Gate Mode Switcher */}
              <div
                style={{
                  display: 'flex',
                  background: 'var(--linen, #EEE9E1)',
                  padding: 3,
                  borderRadius: 10,
                  border: '1px solid var(--silk, #E8E2D9)',
                  gap: 3,
                }}
              >
                <button
                  type="button"
                  onClick={() => setInspectionMode('FIRST_PIECE')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 7,
                    padding: '7px 16px',
                    borderRadius: 7,
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: 12,
                    fontWeight: 700,
                    background: inspectionMode === 'FIRST_PIECE' ? '#1E3A8A' : 'transparent',
                    color: inspectionMode === 'FIRST_PIECE' ? '#FFFFFF' : 'var(--slate, #4A4540)',
                    transition: 'all 0.15s ease',
                  }}
                >
                  <ShieldCheck size={14} />
                  <span>1st Piece (Setup Approval)</span>
                  {firstPieceLogged && (
                    <span
                      style={{
                        fontSize: 9,
                        padding: '1px 5px',
                        borderRadius: 4,
                        background: inspectionMode === 'FIRST_PIECE' ? 'rgba(255,255,255,0.2)' : '#DCFCE7',
                        color: inspectionMode === 'FIRST_PIECE' ? '#FFFFFF' : '#166534',
                      }}
                    >
                      LOGGED
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setInspectionMode('LAST_PIECE')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 7,
                    padding: '7px 16px',
                    borderRadius: 7,
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: 12,
                    fontWeight: 700,
                    background: inspectionMode === 'LAST_PIECE' ? '#8B6914' : 'transparent',
                    color: inspectionMode === 'LAST_PIECE' ? '#FFFFFF' : 'var(--slate, #4A4540)',
                    transition: 'all 0.15s ease',
                  }}
                >
                  <Flag size={14} />
                  <span>Last Piece (Batch Closure)</span>
                  {lastPieceLogged && (
                    <span
                      style={{
                        fontSize: 9,
                        padding: '1px 5px',
                        borderRadius: 4,
                        background: inspectionMode === 'LAST_PIECE' ? 'rgba(255,255,255,0.2)' : '#DCFCE7',
                        color: inspectionMode === 'LAST_PIECE' ? '#FFFFFF' : '#166534',
                      }}
                    >
                      LOGGED
                    </span>
                  )}
                </button>
              </div>

              {/* Shift & Machine Selectors */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Clock size={13} style={{ color: 'var(--ash, #8C857D)' }} />
                  <select
                    value={selectedShiftId || ''}
                    onChange={(e) => setSelectedShiftId(e.target.value)}
                    style={{
                      height: 34,
                      padding: '0 10px',
                      borderRadius: 7,
                      border: '1px solid var(--silk, #E8E2D9)',
                      background: 'var(--bone-white, #FAF8F5)',
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--charcoal, #1C1A18)',
                    }}
                  >
                    {shifts.map((s) => (
                      <option key={s.id} value={s.id}>{s.shiftName}</option>
                    ))}
                  </select>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Cpu size={13} style={{ color: 'var(--ash, #8C857D)' }} />
                  <select
                    value={selectedMachineId || ''}
                    onChange={(e) => setSelectedMachineId(e.target.value)}
                    style={{
                      height: 34,
                      padding: '0 10px',
                      borderRadius: 7,
                      border: '1px solid var(--silk, #E8E2D9)',
                      background: 'var(--bone-white, #FAF8F5)',
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--charcoal, #1C1A18)',
                    }}
                  >
                    {machines.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.machineName} ({m.machineCode})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Scrollable Inspection Content */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px 36px', display: 'flex', flexDirection: 'column', gap: 18 }}>
              {/* PO & Part Specification Dossier */}
              <div
                style={{
                  background: '#FFFFFF',
                  borderRadius: 12,
                  border: '1px solid var(--silk, #E8E2D9)',
                  borderLeft: `4px solid ${inspectionMode === 'FIRST_PIECE' ? '#1E3A8A' : '#8B6914'}`,
                  padding: '16px 20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, fontWeight: 800, color: 'var(--copper-bronze, #8B6914)', background: 'rgba(139,105,20,0.09)', padding: '2px 8px', borderRadius: 5 }}>
                        PO: {selPo.poNumber || selPo.orderNumber || 'N/A'}
                      </span>
                      {selPo.workOrderNo && (
                        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: 'var(--slate, #4A4540)' }}>
                          WO: {selPo.workOrderNo}
                        </span>
                      )}
                      <span style={{ fontSize: 12, color: 'var(--ash, #8C857D)' }}>·</span>
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--slate, #4A4540)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Building2 size={12} /> {selPo.customer?.name || selPo.customerName || 'Internal'}
                      </span>
                    </div>
                    <h2 style={{ fontSize: 18, fontWeight: 800, color: 'var(--charcoal, #1C1A18)', margin: '6px 0 0' }}>
                      {selGauge.gaugeMaster?.gaugeTypeName || selGauge.gaugeTypeName || 'Part'} — Op #{selectedOp.sequenceOrder}: {selectedOp.operationName}
                    </h2>
                  </div>

                  {targetQty > 0 && passedQty >= targetQty && (
                    <button
                      type="button"
                      onClick={() => completeOpMutation.mutate()}
                      disabled={completeOpMutation.isPending}
                      style={{
                        padding: '8px 14px',
                        borderRadius: 8,
                        border: 'none',
                        background: '#166534',
                        color: '#FFFFFF',
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <CheckCircle2 size={14} />
                      Close Operation
                    </button>
                  )}
                </div>

                {/* 5-Cell Part Spec Grid */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: 10 }}>
                  {[
                    { label: 'Job Card / Serial', value: selGauge.serialNumber || 'N/A', mono: true },
                    { label: 'Nominal Size', value: selGauge.nominalSize ? `${selGauge.nominalSize} ${selGauge.sizeUnit || 'mm'}` : 'Standard', mono: true },
                    { label: 'Material Grade', value: selGauge.materialGrade || 'Default Spec', mono: false },
                    { label: 'Assigned Machine', value: selectedOp.machineMaster?.machineName || 'Unassigned', mono: false },
                    { label: 'Machine Target / Progress', value: `${passedQty} / ${targetQty} pcs (${progressPct}%)`, mono: true },
                  ].map((spec) => (
                    <div
                      key={spec.label}
                      style={{
                        padding: '9px 12px',
                        borderRadius: 8,
                        background: 'var(--bone-white, #FAF8F5)',
                        border: '1px solid var(--silk, #E8E2D9)',
                      }}
                    >
                      <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ash, #8C857D)' }}>
                        {spec.label}
                      </div>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 700,
                          color: 'var(--charcoal, #1C1A18)',
                          marginTop: 3,
                          fontFamily: spec.mono ? "'JetBrains Mono', monospace" : 'inherit',
                        }}
                      >
                        {spec.value}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Checklist Parameters Card */}
              <div
                style={{
                  background: '#FFFFFF',
                  borderRadius: 12,
                  border: '1px solid var(--silk, #E8E2D9)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    padding: '14px 20px',
                    borderBottom: '1px solid var(--silk, #E8E2D9)',
                    background: 'var(--bone-white, #FAF8F5)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Ruler size={15} style={{ color: 'var(--copper-bronze, #8B6914)' }} />
                    <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--charcoal, #1C1A18)' }}>
                      {pieceQuestionSet?.name || fallbackInProcessSet?.name || `${inspectionMode === 'FIRST_PIECE' ? 'First Piece' : 'Last Piece'} Verification Parameters`}
                    </span>
                  </div>
                  <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: 'var(--ash, #8C857D)', fontWeight: 600 }}>
                    {activeQuestions.length} Checkpoints
                  </span>
                </div>

                <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {isQSetLoading ? (
                    <div style={{ padding: 32, textAlign: 'center', fontSize: 12, color: 'var(--ash, #8C857D)' }}>
                      Loading checklist parameters...
                    </div>
                  ) : activeQuestions.length === 0 ? (
                    <div
                      style={{
                        padding: 28,
                        textAlign: 'center',
                        borderRadius: 8,
                        border: '1px dashed var(--stone, #C8C2B8)',
                        background: 'var(--bone-white, #FAF8F5)',
                        color: 'var(--ash, #8C857D)',
                        fontSize: 12,
                      }}
                    >
                      No dedicated parameters configured for this operation yet. You can still record the overall {inspectionMode === 'FIRST_PIECE' ? 'First Piece' : 'Last Piece'} verdict below.
                    </div>
                  ) : (
                    activeQuestions.map((q: any, idx: number) => {
                      const ans = questionAnswers[q.id!] || { status: 'PASS', actualValue: '', remarks: '' };
                      const isFailed = ans.status === 'FAIL';
                      return (
                        <div
                          key={q.id || idx}
                          style={{
                            padding: '12px 14px',
                            borderRadius: 10,
                            border: isFailed ? '1px solid rgba(185,28,28,0.4)' : '1px solid var(--silk, #E8E2D9)',
                            background: isFailed ? '#FEF2F2' : 'var(--bone-white, #FAF8F5)',
                            display: 'grid',
                            gridTemplateColumns: 'minmax(220px, 2fr) minmax(150px, 1fr) auto',
                            alignItems: 'center',
                            gap: 14,
                          }}
                        >
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, fontWeight: 800, color: 'var(--copper-bronze, #8B6914)' }}>
                                {String(idx + 1).padStart(2, '0')}
                              </span>
                              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--charcoal, #1C1A18)' }}>
                                {q.questionText}
                              </span>
                              {q.isCritical && (
                                <span style={{ fontSize: 9, fontWeight: 800, padding: '1px 6px', borderRadius: 4, background: '#FEE2E2', color: '#B91C1C', textTransform: 'uppercase' }}>
                                  Critical
                                </span>
                              )}
                            </div>
                            <div style={{ display: 'flex', gap: 10, marginTop: 4, fontSize: 11, color: 'var(--ash, #8C857D)', flexWrap: 'wrap' }}>
                              {q.questionType === 'NUMERIC' && (q.minValue != null || q.maxValue != null) && (
                                <span style={{ fontFamily: "'JetBrains Mono', monospace", fontWeight: 700, color: 'var(--copper-dark, #6F5100)' }}>
                                  Spec: {q.minValue ?? '-'} to {q.maxValue ?? '-'} {q.unit || ''}
                                </span>
                              )}
                              {q.checkingMethod && <span>Method: {q.checkingMethod}</span>}
                            </div>
                          </div>

                          {/* Reading Input */}
                          <div>
                            {q.questionType === 'NUMERIC' ? (
                              <input
                                type="number"
                                step="any"
                                placeholder={`Actual (${q.unit || 'val'})`}
                                value={ans.actualValue || ''}
                                onChange={(e) => updateAnswer(q, { actualValue: e.target.value })}
                                style={{
                                  width: '100%',
                                  height: 36,
                                  padding: '0 10px',
                                  borderRadius: 7,
                                  border: isFailed ? '1.5px solid #B91C1C' : '1px solid var(--silk, #E8E2D9)',
                                  background: '#FFFFFF',
                                  fontFamily: "'JetBrains Mono', monospace",
                                  fontSize: 13,
                                  fontWeight: 700,
                                  color: 'var(--charcoal, #1C1A18)',
                                }}
                              />
                            ) : (
                              <input
                                type="text"
                                placeholder="Observation / note..."
                                value={ans.actualValue || ''}
                                onChange={(e) => updateAnswer(q, { actualValue: e.target.value })}
                                style={{
                                  width: '100%',
                                  height: 36,
                                  padding: '0 10px',
                                  borderRadius: 7,
                                  border: '1px solid var(--silk, #E8E2D9)',
                                  background: '#FFFFFF',
                                  fontSize: 12,
                                  color: 'var(--charcoal, #1C1A18)',
                                }}
                              />
                            )}
                          </div>

                          {/* Pass / Fail Pill */}
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button
                              type="button"
                              onClick={() => updateAnswer(q, { status: 'PASS' })}
                              style={{
                                padding: '7px 12px',
                                borderRadius: 7,
                                border: ans.status === 'PASS' ? '1.5px solid #166534' : '1px solid var(--silk, #E8E2D9)',
                                background: ans.status === 'PASS' ? '#166534' : '#FFFFFF',
                                color: ans.status === 'PASS' ? '#FFFFFF' : 'var(--slate, #4A4540)',
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                              }}
                            >
                              <Check size={12} /> Pass
                            </button>
                            <button
                              type="button"
                              onClick={() => updateAnswer(q, { status: 'FAIL' })}
                              style={{
                                padding: '7px 12px',
                                borderRadius: 7,
                                border: ans.status === 'FAIL' ? '1.5px solid #B91C1C' : '1px solid var(--silk, #E8E2D9)',
                                background: ans.status === 'FAIL' ? '#B91C1C' : '#FFFFFF',
                                color: ans.status === 'FAIL' ? '#FFFFFF' : 'var(--slate, #4A4540)',
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                              }}
                            >
                              <X size={12} /> Fail
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Final Verdict & Submit Card */}
              <div
                style={{
                  background: '#FFFFFF',
                  borderRadius: 12,
                  border: '1px solid var(--silk, #E8E2D9)',
                  padding: '18px 20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                }}
              >
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <button
                    type="button"
                    onClick={() => setOverallResult('PASS')}
                    style={{
                      padding: '12px 16px',
                      borderRadius: 10,
                      border: overallResult === 'PASS' ? '2px solid #166534' : '1px solid var(--silk, #E8E2D9)',
                      background: overallResult === 'PASS' ? '#F0FDF4' : 'var(--bone-white, #FAF8F5)',
                      color: overallResult === 'PASS' ? '#166534' : 'var(--slate, #4A4540)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      fontSize: 13,
                      fontWeight: 800,
                    }}
                  >
                    <CheckCircle2 size={17} />
                    Approve {inspectionMode === 'FIRST_PIECE' ? 'First Piece' : 'Last Piece'} (PASS)
                  </button>

                  <button
                    type="button"
                    onClick={() => setOverallResult('FAIL')}
                    style={{
                      padding: '12px 16px',
                      borderRadius: 10,
                      border: overallResult === 'FAIL' ? '2px solid #B91C1C' : '1px solid var(--silk, #E8E2D9)',
                      background: overallResult === 'FAIL' ? '#FEF2F2' : 'var(--bone-white, #FAF8F5)',
                      color: overallResult === 'FAIL' ? '#B91C1C' : 'var(--slate, #4A4540)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      fontSize: 13,
                      fontWeight: 800,
                    }}
                  >
                    <XCircle size={17} />
                    Reject & Escalate NC (FAIL)
                  </button>
                </div>

                {overallResult === 'FAIL' && (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '2fr 1fr',
                      gap: 12,
                      padding: 12,
                      borderRadius: 8,
                      background: '#FEF2F2',
                      border: '1px solid rgba(185,28,28,0.25)',
                    }}
                  >
                    <div>
                      <label style={{ fontSize: 11, fontWeight: 700, color: '#991B1B', display: 'block', marginBottom: 4 }}>
                        Rejection Reason
                      </label>
                      <select
                        value={rejectionReason}
                        onChange={(e) => setRejectionReason(e.target.value)}
                        style={{
                          width: '100%',
                          height: 36,
                          padding: '0 10px',
                          borderRadius: 6,
                          border: '1px solid rgba(185,28,28,0.35)',
                          background: '#FFFFFF',
                          fontSize: 12,
                          fontWeight: 600,
                        }}
                      >
                        {REJECTION_REASONS.map((r) => (
                          <option key={r} value={r}>{r}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label style={{ fontSize: 11, fontWeight: 700, color: '#991B1B', display: 'block', marginBottom: 4 }}>
                        Disposition
                      </label>
                      <select
                        value={rejectionAction}
                        onChange={(e) => setRejectionAction(e.target.value as 'REWORK' | 'SCRAP')}
                        style={{
                          width: '100%',
                          height: 36,
                          padding: '0 10px',
                          borderRadius: 6,
                          border: '1px solid rgba(185,28,28,0.35)',
                          background: '#FFFFFF',
                          fontSize: 12,
                          fontWeight: 600,
                        }}
                      >
                        <option value="REWORK">Rework</option>
                        <option value="SCRAP">Scrap</option>
                      </select>
                    </div>
                  </div>
                )}

                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--slate, #4A4540)', display: 'block', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Inspector Remarks (Optional)
                  </label>
                  <textarea
                    rows={2}
                    placeholder="Add setup notes, tooling offset observations, or batch closure remarks..."
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      borderRadius: 8,
                      border: '1px solid var(--silk, #E8E2D9)',
                      background: 'var(--bone-white, #FAF8F5)',
                      fontSize: 12,
                      color: 'var(--charcoal, #1C1A18)',
                      resize: 'vertical',
                    }}
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 4 }}>
                  <button
                    type="button"
                    onClick={handleResetForm}
                    style={{
                      padding: '9px 14px',
                      borderRadius: 8,
                      border: '1px solid var(--silk, #E8E2D9)',
                      background: '#FFFFFF',
                      color: 'var(--slate, #4A4540)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <RotateCcw size={13} />
                    Reset Form
                  </button>

                  <button
                    type="button"
                    disabled={submitMutation.isPending}
                    onClick={() => submitMutation.mutate()}
                    style={{
                      padding: '10px 24px',
                      borderRadius: 8,
                      border: 'none',
                      background: overallResult === 'FAIL'
                        ? '#B91C1C'
                        : inspectionMode === 'FIRST_PIECE'
                          ? '#1E3A8A'
                          : 'var(--copper-bronze, #8B6914)',
                      color: '#FFFFFF',
                      fontSize: 13,
                      fontWeight: 700,
                      cursor: submitMutation.isPending ? 'not-allowed' : 'pointer',
                      boxShadow: '0 4px 12px rgba(28, 26, 24, 0.14)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <ClipboardCheck size={15} />
                    {submitMutation.isPending
                      ? 'Submitting...'
                      : `Submit ${inspectionMode === 'FIRST_PIECE' ? 'First Piece' : 'Last Piece'} Record`}
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
