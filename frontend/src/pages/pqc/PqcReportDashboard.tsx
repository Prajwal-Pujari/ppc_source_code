import React, { useState, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, FileText, Printer, Download, ChevronRight, ChevronDown, FileCheck, CheckCircle2, Package, Loader2, X, Lock, Eye } from 'lucide-react';
import html2canvas from 'html2canvas-pro';
import { jsPDF } from 'jspdf';
import { getPurchaseOrders, getPurchaseOrderGauges } from '@/api/purchase-orders.api';
import { reportsApi } from '@/api/reports.api';
import toast from 'react-hot-toast';
import type { QualityReportDto, GaugeOperation } from '@/types/domain.types';
import InProcessReportView from './reports/InProcessReportView';
import PdirReportView from './reports/PdirReportView';
import LayoutReportView from './reports/LayoutReportView';
import FaiReportView from './reports/FaiReportView';
import FirstLastPieceReportView from './reports/FirstLastPieceReportView';
import { reportConfigApi, type ReportConfiguration } from '@/api/reportConfig.api';
import { shiftsApi, type FactoryShift } from '@/api/shifts.api';
import { getGaugeOperations } from '@/api/gauges.api';

type ReportType = 'IN_PROCESS' | 'PIECE' | 'PDIR' | 'LAYOUT' | 'FAI' | 'FAR' | 'INCOMING';

const reportTypes: { id: ReportType; label: string }[] = [
  { id: 'IN_PROCESS', label: 'In-Process Report' },
  { id: 'PIECE', label: '1st & Last Piece Report' },
  { id: 'PDIR', label: 'PDIR (Pre-Dispatch)' },
  // { id: 'LAYOUT', label: 'Layout Inspection' },
  // { id: 'FAI', label: 'FAI (First Article)' },
  // { id: 'FAR', label: 'FAR' },
  // { id: 'INCOMING', label: 'Incoming Inspection' },
];

/* ─── Main dashboard ─── */
export default function PqcReportDashboard() {
  const [searchTerm, setSearchTerm] = useState('');
  const [expandedPoId, setExpandedPoId] = useState<string | null>(null);
  const [selectedGaugeId, setSelectedGaugeId] = useState<string | null>(null);
  const [selectedReportType, setSelectedReportType] = useState<ReportType>('IN_PROCESS');
  const [showPdirPreview, setShowPdirPreview] = useState(false);
  const [reportConfig, setReportConfig] = useState<ReportConfiguration | null>(null);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const reportRef = useRef<HTMLDivElement>(null);

  // Fetch report config
  useEffect(() => {
    reportConfigApi.get().then(res => setReportConfig(res.data)).catch(console.error);
  }, []);

  // Fetch all POs
  const { data: pos = [], isLoading: posLoading } = useQuery({
    queryKey: ['report-pos', searchTerm],
    queryFn: async () => {
      const res = await getPurchaseOrders({ page: 0, size: 50, search: searchTerm || undefined });
      return res.data?.content ?? [];
    },
  });

  // Fetch gauges for the expanded PO
  const { data: gauges = [], isLoading: gaugesLoading } = useQuery({
    queryKey: ['report-gauges', expandedPoId],
    queryFn: async () => {
      const res = await getPurchaseOrderGauges(expandedPoId!);
      return res.data ?? [];
    },
    enabled: !!expandedPoId,
  });

  useEffect(() => {
    if (searchTerm && pos.length === 1 && !expandedPoId) {
      setExpandedPoId(pos[0].id);
    }
  }, [pos, searchTerm, expandedPoId]);

  const [activeSubReport, setActiveSubReport] = useState<string>('ALL');
  const [selectedMachineFilter, setSelectedMachineFilter] = useState<string>('ALL');

  useEffect(() => {
    setActiveSubReport('ALL');
    setSelectedMachineFilter('ALL');
  }, [selectedGaugeId]);

  // Fetch report for the selected part / product
  const { data: reportData, isLoading: reportLoading, error: reportError } = useQuery({
    queryKey: ['pqc-report', selectedGaugeId, selectedReportType],
    queryFn: async () => {
      const res = await reportsApi.getReportByGauge(selectedGaugeId!, selectedReportType);
      return res.data ?? null;
    },
    enabled: !!selectedGaugeId,
    retry: 1,
  });

  const formatReportDate = (dInput: any): string => {
    if (!dInput) return '';
    const str = String(dInput).trim();
    if (/^\d{2}-\d{2}-\d{4}$/.test(str)) {
      return str;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
      const [y, m, d] = str.split('-');
      return `${d}-${m}-${y}`;
    }
    const d = new Date(dInput);
    if (isNaN(d.getTime())) return str;
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}-${month}-${year}`;
  };

  // Extract unique machines assigned across operations so multi-machine split POs can be viewed/exported per machine
  const reportMachines = React.useMemo(() => {
    if (!reportData?.operations) return [];
    const map = new Map<string, { key: string; name: string; code?: string; allocatedQuantity?: number }>();
    reportData.operations.forEach((op) => {
      if (op.machineId || op.machineName) {
        const key = op.machineId || op.machineName!;
        if (!map.has(key)) {
          map.set(key, {
            key,
            name: op.machineName || op.machineCode || 'Machine',
            code: op.machineCode,
            allocatedQuantity: op.allocatedQuantity,
          });
        }
      }
    });
    return Array.from(map.values());
  }, [reportData]);

  // Scope reportData by selected machine when a specific machine is chosen
  const machineScopedReportData = React.useMemo(() => {
    if (!reportData) return null;
    if (selectedMachineFilter === 'ALL') return reportData;
    const ops = (reportData.operations || []).filter(
      (op) => (op.machineId || op.machineName) === selectedMachineFilter
    );
    const machineTargetQty = ops.length > 0 && ops[0].allocatedQuantity ? ops[0].allocatedQuantity : reportData.targetQuantity;
    return {
      ...reportData,
      targetQuantity: machineTargetQty,
      operations: ops,
    };
  }, [reportData, selectedMachineFilter]);

  const subReports = React.useMemo(() => {
    if (!machineScopedReportData?.operations) return [];
    const map = new Map<string, { date: string, shiftName: string, firstEpoch: number }>();
    machineScopedReportData.operations.forEach(op => {
      op.batches?.forEach(b => {
        if (!b.shiftName) return;
        const dateStr = formatReportDate(b.logTime);
        const key = `${dateStr}__${b.shiftName}`;
        const epoch = new Date(b.logTime).getTime();
        if (!map.has(key)) {
          map.set(key, { date: dateStr, shiftName: b.shiftName, firstEpoch: isNaN(epoch) ? 0 : epoch });
        } else {
          const item = map.get(key)!;
          if (!isNaN(epoch) && epoch < item.firstEpoch) item.firstEpoch = epoch;
        }
      });
    });
    return Array.from(map.values()).sort((a, b) => a.firstEpoch - b.firstEpoch);
  }, [machineScopedReportData]);

  const getSubReportData = React.useCallback((sub: { date: string, shiftName: string }) => {
    if (!machineScopedReportData) return { data: null, matchedApproval: undefined };
    const dataClone = JSON.parse(JSON.stringify(machineScopedReportData)) as QualityReportDto;
    let matchedApproval = undefined;
    if (dataClone.approvals) {
      matchedApproval = dataClone.approvals.find((a: any) => {
        const aDate = formatReportDate(a.inspectionDate);
        return aDate === sub.date && (!a.shiftName || a.shiftName === sub.shiftName);
      }) || dataClone.approvals.find((a: any) => formatReportDate(a.inspectionDate) === sub.date);
    }
    dataClone.operations = (dataClone.operations || []).map(op => {
      const filteredBatches = (op.batches || []).filter(b => {
        const d = formatReportDate(b.logTime);
        return d === sub.date && b.shiftName === sub.shiftName;
      });
      return { ...op, batches: filteredBatches };
    }).filter(op => op.batches.length > 0);
    return { data: dataClone, matchedApproval };
  }, [machineScopedReportData]);

  const filteredReportData = React.useMemo(() => {
    if (!machineScopedReportData) return { data: null, matchedApproval: undefined };
    if (activeSubReport === 'ALL') {
      if (subReports.length === 1) {
        return getSubReportData(subReports[0]);
      }
      return { data: machineScopedReportData, matchedApproval: undefined };
    }
    const [filterDate, filterShift] = activeSubReport.split('__');
    return getSubReportData({ date: filterDate, shiftName: filterShift });
  }, [machineScopedReportData, activeSubReport, subReports, getSubReportData]);

  const isInspectionDone = React.useMemo(() => {
    if (!reportData) return false;
    if (typeof reportData.isInspectionCompleted === 'boolean') return reportData.isInspectionCompleted;
    if (reportData.gaugeStatus === 'COMPLETED') return true;
    if (!reportData.operations || reportData.operations.length === 0) return false;
    return reportData.operations.every(op => op.operationStatus === 'COMPLETED');
  }, [reportData]);

  const handleTogglePo = (poId: string) => {
    if (expandedPoId === poId) {
      setExpandedPoId(null);
    } else {
      setExpandedPoId(poId);
    }
  };

  const handleSelectGauge = (gaugeId: string) => {
    setSelectedGaugeId(gaugeId);
    setShowPdirPreview(false);
    setIsMobileDrawerOpen(false);
  };

  const [isExporting, setIsExporting] = useState<false | 'view' | 'download'>(false);

  const exportPdf = async (action: 'view' | 'download') => {
    if (!reportRef.current) return;
    setIsExporting(action);
    const toastId = toast.loading('Generating PDF...');
    try {
      // Clone the report node to avoid messing up the live view
      const clone = reportRef.current.cloneNode(true) as HTMLElement;

      // Temporarily position the clone in the top-left corner behind viewport elements so html2canvas captures exact coordinates without off-screen clipping
      clone.style.position = 'fixed';
      clone.style.top = '0px';
      clone.style.left = '0px';
      clone.style.zIndex = '-9999';
      clone.style.pointerEvents = 'none';
      clone.style.width = '1123px';
      clone.style.maxWidth = 'none';
      clone.style.height = 'max-content';
      clone.style.background = '#ffffff';

      const signatures = clone.querySelector('.print-signatures') as HTMLElement;
      if (signatures) signatures.style.display = 'flex';

      const scrollableDivs = clone.querySelectorAll('div');
      scrollableDivs.forEach((div) => {
        const style = window.getComputedStyle(div);
        if (style.overflowX === 'auto' || style.overflowX === 'scroll' || style.overflow === 'hidden' || div.style.overflowX === 'auto') {
          div.style.overflowX = 'visible';
          div.style.overflow = 'visible';
        }
      });

      document.body.appendChild(clone);

      // Check if the report is chunked into discrete pages
      const pages = clone.querySelectorAll('.pdf-page');

      const html2canvasFn = typeof html2canvas === 'function' ? html2canvas : (html2canvas as any).default;
      const pdf = new jsPDF('l', 'mm', 'a4'); // landscape
      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfHeight = pdf.internal.pageSize.getHeight();

      if (pages.length > 0) {
        for (let i = 0; i < pages.length; i++) {
          const pageEl = pages[i] as HTMLElement;
          // Preserve flexbox layout on the page so header/footer and table spacing match screen exactly
          pageEl.style.display = 'flex';

          const canvas = await html2canvasFn(pageEl, {
            scale: 2,
            useCORS: true,
            windowWidth: 1123,
            scrollX: 0,
            scrollY: 0,
            backgroundColor: '#ffffff'
          });
          const imgData = canvas.toDataURL('image/png');

          // Calculate height proportionally to fit width
          let imgHeight = (canvas.height * pdfWidth) / canvas.width;
          let finalWidth = pdfWidth;
          let xOffset = 0;

          // If the rendered page is taller than an A4 page, scale it down to fit the height
          if (imgHeight > pdfHeight) {
            finalWidth = (canvas.width * pdfHeight) / canvas.height;
            imgHeight = pdfHeight;
            // Center it horizontally
            xOffset = (pdfWidth - finalWidth) / 2;
          }

          if (i > 0) pdf.addPage();
          pdf.addImage(imgData, 'PNG', xOffset, 0, finalWidth, imgHeight);
        }
      } else {
        // Fallback for reports that are not explicitly chunked
        const canvas = await html2canvasFn(clone, { scale: 2, useCORS: true, windowWidth: clone.scrollWidth });
        const imgData = canvas.toDataURL('image/png');

        let position = 0;
        const pageHeight = pdf.internal.pageSize.getHeight();
        const totalImgHeight = (canvas.height * pdfWidth) / canvas.width;

        pdf.addImage(imgData, 'PNG', 0, position, pdfWidth, totalImgHeight);

        // Handle multi-page export by slicing
        let heightLeft = totalImgHeight - pageHeight;
        while (heightLeft > 0) {
          position = heightLeft - totalImgHeight;
          pdf.addPage();
          pdf.addImage(imgData, 'PNG', 0, position, pdfWidth, totalImgHeight);
          heightLeft -= pageHeight;
        }
      }

      if (action === 'download') {
        const filename = `Inspection_Report_${reportData?.poNumber || 'Generated'}.pdf`;
        pdf.save(filename);
        toast.success('PDF downloaded successfully!', { id: toastId });
      } else {
        const pdfBlob = pdf.output('blob');
        const blobUrl = URL.createObjectURL(pdfBlob);
        window.open(blobUrl, '_blank');
        toast.success('PDF opened in a new tab!', { id: toastId });
      }

      // Clean up the clone
      document.body.removeChild(clone);
    } catch (e) {
      console.error('Failed to export PDF', e);
      toast.error('Failed to generate PDF: ' + String(e), { id: toastId });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bone-white)' }}>
      <div className={isMobileDrawerOpen ? "po-drawer-overlay open" : "po-drawer-overlay"} onClick={() => setIsMobileDrawerOpen(false)} />

      {/* ─── Header ─── */}
      <div className="hide-on-print mobile-flex-wrap mobile-p-16" style={{
        padding: '20px 28px', background: 'white', borderBottom: '1px solid var(--silk)',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
      }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700, color: 'var(--charcoal)', display: 'flex', alignItems: 'center', gap: 10, margin: 0 }}>
            <FileCheck size={24} color="var(--copper-bronze)" />
            Quality Control Reports
          </h1>
          <p style={{ color: 'var(--slate)', fontSize: 13, marginTop: 4 }}>
            Select a Purchase Order → Part to generate inspection reports.
          </p>
          </div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <button
              onClick={() => setIsMobileDrawerOpen(true)}
              className="btn btn-secondary mobile-only"
              style={{ padding: '8px 16px', borderRadius: 6, fontSize: 13, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 8 }}
            >
              <Package size={16} /> Select PO
            </button>
            {selectedGaugeId && (
              <>
                <button onClick={() => setSelectedGaugeId(null)} className="btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 16px', borderRadius: 6, border: '1px solid var(--stone)', background: 'white', cursor: 'pointer' }}>
                  <X size={16} /> Close
                </button>
            <button onClick={() => exportPdf('view')} disabled={!!isExporting} className="btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 16px', borderRadius: 6, border: '1px solid var(--stone)', background: 'white', cursor: isExporting ? 'not-allowed' : 'pointer', opacity: isExporting ? 0.7 : 1 }}>
              {isExporting === 'view' ? <Loader2 size={16} className="animate-spin" /> : <FileText size={16} />}
              View PDF
            </button>
              <button onClick={() => exportPdf('download')} disabled={!!isExporting} className="btn-primary" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 16px', borderRadius: 6, border: 'none', background: isExporting ? 'var(--ash)' : 'var(--copper-bronze)', color: 'white', cursor: isExporting ? 'not-allowed' : 'pointer' }}>
                {isExporting === 'download' ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
                Download PDF
              </button>
              </>
            )}
          </div>
        </div>

      {/* ─── Body ─── */}
      <div className="mobile-stack" style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>

        {/* ─── Left panel: PO list ─── */}
        <div className={`hide-on-print po-sidebar-drawer ${isMobileDrawerOpen ? 'open' : ''}`} style={{
          width: 340, minWidth: 340, background: 'white', borderRight: '1px solid var(--silk)',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
          maxHeight: '100%', /* On mobile this will share height with main if not scrollable, but since flex: 1 is used, it should adapt */
        }}>
          {/* Search */}
          <div style={{ padding: '16px 16px 12px' }}>
            <div style={{ position: 'relative' }}>
              <Search size={15} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--ash)' }} />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Filter POs…"
                style={{
                  width: '100%', padding: '9px 12px 9px 34px', borderRadius: 6,
                  border: '1px solid var(--stone)', fontSize: 13, outline: 'none',
                  background: 'var(--bone-white)',
                }}
              />
            </div>
          </div>

          {/* PO + Gauge flat list */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '0 16px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {posLoading && (
              <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--ash)', fontSize: 13 }}>
                Loading…
              </div>
            )}

            {!posLoading && pos.length === 0 && (
              <div style={{ textAlign: 'center', padding: '40px 16px', color: 'var(--ash)' }}>
                <FileText size={28} style={{ margin: '0 auto 10px', opacity: 0.4 }} />
                <p style={{ fontSize: 13 }}>No purchase orders found.</p>
              </div>
            )}

            {pos.map((po: any) => {
              const isExpanded = expandedPoId === po.id;
              return (
                <div key={po.id}>
                  {/* PO row - plain button */}
                  <button
                    type="button"
                    onClick={() => handleTogglePo(po.id)}
                    style={{
                      width: '100%', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
                      padding: '12px 14px', cursor: 'pointer',
                      background: isExpanded ? 'var(--linen)' : 'white',
                      border: '1px solid var(--silk)', borderRadius: isExpanded ? '8px 8px 0 0' : 8,
                      textAlign: 'left', gap: 8
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flex: 1 }}>
                      <Package size={18} color="var(--copper-bronze)" style={{ marginTop: 2, flexShrink: 0 }} />
                      <div style={{ flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--charcoal)' }}>{po.poNumber}</span>
                          {po.status && (
                            <span style={{ fontSize: 10, fontWeight: 600, padding: '2px 6px', borderRadius: 4, background: '#EAE8E1', color: 'var(--charcoal)' }}>
                              {po.status}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--copper-bronze)', marginTop: 2 }}>
                          Customer: {po.customerName || 'Internal / Stock'}
                        </div>
                        <div style={{ display: 'flex', gap: 10, fontSize: 11, color: 'var(--slate)', marginTop: 4, flexWrap: 'wrap' }}>
                          <span>Parts: {po.completedGauges || 0}/{po.totalGauges || 0}</span>
                          {po.orderDate && <span>Date: {new Date(po.orderDate).toLocaleDateString()}</span>}
                        </div>
                      </div>
                    </div>
                    <div style={{ marginTop: 2 }}>
                      {isExpanded
                        ? <ChevronDown size={16} color="var(--ash)" />
                        : <ChevronRight size={16} color="var(--ash)" />}
                    </div>
                  </button>

                  {/* Gauge rows — completely separate from the PO button above */}
                  {isExpanded && (
                    <div style={{ border: '1px solid var(--silk)', borderTop: 'none', borderRadius: '0 0 8px 8px', overflow: 'hidden' }}>
                      {gaugesLoading ? (
                        <div style={{ padding: 14, fontSize: 12, color: 'var(--ash)' }}>Loading parts…</div>
                      ) : gauges.length === 0 ? (
                        <div style={{ padding: 14, fontSize: 12, color: 'var(--ash)' }}>No parts found for this PO.</div>
                      ) : (
                        gauges.map((g: any) => {
                          const isSelected = selectedGaugeId === g.id;
                          return (
                            <button
                              key={g.id}
                              type="button"
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleSelectGauge(g.id);
                              }}
                              style={{
                                width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                padding: '12px 14px 12px 16px', cursor: 'pointer',
                                background: isSelected ? 'rgba(139,105,20,0.08)' : '#FAFAF8',
                                border: 'none', borderTop: '1px solid var(--silk)',
                                borderLeft: isSelected ? '3px solid var(--copper-bronze)' : '3px solid transparent',
                                textAlign: 'left',
                                transition: 'all 0.15s',
                              }}
                              onMouseEnter={e => { if (!isSelected) (e.currentTarget as HTMLElement).style.background = '#F5F3EE'; }}
                              onMouseLeave={e => { if (!isSelected) (e.currentTarget as HTMLElement).style.background = '#FAFAF8'; }}
                            >
                              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flex: 1 }}>
                                <div style={{
                                  width: 28, height: 28, borderRadius: 6,
                                  background: isSelected ? 'var(--copper-bronze)' : 'var(--silk)',
                                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                                  color: isSelected ? 'white' : 'var(--slate)', fontSize: 12, fontWeight: 700,
                                  flexShrink: 0, marginTop: 2
                                }}>
                                  G
                                </div>
                                <div style={{ flex: 1 }}>
                                  <div style={{ fontSize: 13, fontWeight: 700, color: isSelected ? 'var(--copper-bronze)' : 'var(--charcoal)', wordBreak: 'break-all' }}>
                                    {g.serialNumber || g.gaugeId || 'SN N/A'}
                                  </div>
                                  <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--charcoal)', marginTop: 2 }}>
                                    Part: {g.gaugeTypeName || g.partName || 'Part'}
                                  </div>
                                  <div style={{ display: 'flex', gap: 10, fontSize: 11, color: 'var(--slate)', marginTop: 3, flexWrap: 'wrap' }}>
                                    {g.batchQuantity && <span>Qty: {g.batchQuantity}</span>}
                                    {g.status && <span>Status: {g.status}</span>}
                                    {g.currentLocation && <span>Loc: {g.currentLocation}</span>}
                                  </div>
                                </div>
                              </div>
                              <div style={{ flexShrink: 0, marginLeft: 8 }}>
                                {isSelected ? (
                                  <CheckCircle2 size={16} color="var(--copper-bronze)" />
                                ) : (
                                  <span style={{ fontSize: 11, color: 'var(--ash)', fontStyle: 'italic' }}>View</span>
                                )}
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* ─── Right panel: Report area ─── */}
        <div className="mobile-p-16 mobile-w-full" style={{ flex: 1, overflowY: 'auto', overflowX: 'auto', padding: 28, background: 'var(--bone-white)' }}>
          {!selectedGaugeId ? (
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%',
              flexDirection: 'column', color: 'var(--ash)',
            }}>
              <FileCheck size={48} style={{ opacity: 0.15, marginBottom: 16 }} />
              <p style={{ fontSize: 16, fontWeight: 500 }}>No item selected.</p>
              <p style={{ fontSize: 13 }}>
                Expand a Purchase Order on the left, then click on a specific Part to view its report.
              </p>
            </div>
          ) : (
            <div style={{ maxWidth: 1250, margin: '0 auto' }}>
              {(() => {
                const selG = gauges.find((g: any) => g.id === selectedGaugeId);
                const selPo = pos.find((p: any) => p.id === expandedPoId);
                if (!selG && !selPo) return null;
                return (
                  <div className="hide-on-print" style={{
                    background: 'white', border: '1px solid var(--silk)', borderRadius: 10, padding: '16px 20px',
                    marginBottom: 20, boxShadow: '0 2px 6px rgba(0,0,0,0.03)'
                  }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, borderBottom: '1px solid var(--silk)', paddingBottom: 12, marginBottom: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 16, fontWeight: 700, color: 'var(--charcoal)' }}>
                          {selG?.serialNumber || selG?.gaugeId || 'SN N/A'}
                        </span>
                        <span style={{ fontSize: 12, fontWeight: 600, padding: '3px 10px', borderRadius: 12, background: 'var(--linen)', color: 'var(--copper-bronze)' }}>
                          {selG?.gaugeTypeName || selG?.partName || 'Part'}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', background: '#F5F3EE', padding: '4px 12px', borderRadius: 6 }}>
                        Customer: {selPo?.customerName || 'Internal / Stock'}
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, fontSize: 12, color: 'var(--slate)' }}>
                      <span><strong style={{ color: 'var(--charcoal)' }}>PO Number:</strong> {selPo?.poNumber || 'N/A'}</span>
                      {selPo?.status && <span><strong style={{ color: 'var(--charcoal)' }}>PO Status:</strong> {selPo.status}</span>}
                      {selG?.batchQuantity && <span><strong style={{ color: 'var(--charcoal)' }}>Batch Qty:</strong> {selG.batchQuantity} units</span>}
                      {selG?.currentLocation && <span><strong style={{ color: 'var(--charcoal)' }}>Location:</strong> {selG.currentLocation}</span>}
                      {selPo?.orderDate && <span><strong style={{ color: 'var(--charcoal)' }}>Order Date:</strong> {new Date(selPo.orderDate).toLocaleDateString()}</span>}
                    </div>
                  </div>
                );
              })()}

              {/* Report type tabs */}
              <div className="hide-on-print" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 24 }}>
                {reportTypes.map(rt => {
                  const isSelected = selectedReportType === rt.id;
                  const isPdir = rt.id === 'PDIR';
                  return (
                    <button
                      key={rt.id}
                      type="button"
                      onClick={() => setSelectedReportType(rt.id)}
                      style={{
                        padding: '8px 14px', borderRadius: 6, fontSize: 12, fontWeight: 600,
                        cursor: 'pointer', transition: 'all 0.15s',
                        border: isSelected ? '2px solid var(--copper-bronze)' : '1px solid var(--stone)',
                        background: isSelected ? 'white' : 'var(--warm-white)',
                        color: isSelected ? 'var(--copper-bronze)' : 'var(--slate)',
                        boxShadow: isSelected ? '0 2px 8px rgba(139,105,20,0.12)' : 'none',
                        display: 'inline-flex', alignItems: 'center', gap: 6
                      }}
                    >
                      {isPdir && !isInspectionDone && (
                        <Lock size={12} color={isSelected ? 'var(--copper-bronze)' : 'var(--slate)'} />
                      )}
                      {isPdir && isInspectionDone && (
                        <CheckCircle2 size={13} color="#166534" />
                      )}
                      <span>{rt.label}</span>
                      {isPdir && !isInspectionDone && (
                        <span style={{
                          fontSize: 10,
                          fontWeight: 700,
                          padding: '1px 6px',
                          borderRadius: 8,
                          background: isSelected ? 'var(--linen)' : 'var(--silk)',
                          color: isSelected ? 'var(--copper-bronze)' : 'var(--slate)'
                        }}>
                          Locked
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Report document */}
              <div style={{ background: '#f8f9fa', padding: '24px', width: '100%', overflowX: 'auto' }}>

                {/* Per-Machine Report Selector (for multi-machine split POs) */}
                {reportMachines.length > 1 && (
                  <div className="hide-on-print" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 14, width: '100%', maxWidth: '210mm' }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--slate)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      Machine Report:
                    </span>
                    <button
                      onClick={() => { setSelectedMachineFilter('ALL'); setActiveSubReport('ALL'); }}
                      style={{
                        padding: '6px 14px', borderRadius: 20, border: '1px solid #1d4ed8',
                        background: selectedMachineFilter === 'ALL' ? '#1d4ed8' : 'white',
                        color: selectedMachineFilter === 'ALL' ? 'white' : '#1d4ed8',
                        cursor: 'pointer', fontWeight: 600, fontSize: 12
                      }}
                    >
                      All Machines ({reportMachines.length})
                    </button>
                    {reportMachines.map(m => (
                      <button
                        key={m.key}
                        onClick={() => { setSelectedMachineFilter(m.key); setActiveSubReport('ALL'); }}
                        style={{
                          padding: '6px 14px', borderRadius: 20, border: '1px solid #1d4ed8',
                          background: selectedMachineFilter === m.key ? '#1d4ed8' : 'white',
                          color: selectedMachineFilter === m.key ? 'white' : '#1d4ed8',
                          cursor: 'pointer', fontWeight: 600, fontSize: 12
                        }}
                      >
                        {m.name}{m.code ? ` (${m.code})` : ''}{m.allocatedQuantity ? ` · ${m.allocatedQuantity} pcs` : ''}
                      </button>
                    ))}
                  </div>
                )}

                {/* Report Tabs / Buttons */}
                {subReports.length > 0 && (
                  <div className="hide-on-print" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 20, width: '100%', maxWidth: '210mm' }}>
                    <button
                      onClick={() => setActiveSubReport('ALL')}
                      style={{
                        padding: '8px 16px', borderRadius: 20, border: '1px solid var(--copper-bronze)',
                        background: activeSubReport === 'ALL' ? 'var(--copper-bronze)' : 'white',
                        color: activeSubReport === 'ALL' ? 'white' : 'var(--copper-bronze)',
                        cursor: 'pointer', fontWeight: 600, fontSize: 13
                      }}
                    >
                      All Shifts ({subReports.length} Separate Sheets)
                    </button>
                    {subReports.map(sub => {
                      const key = `${sub.date}__${sub.shiftName}`;
                      return (
                        <button
                          key={key}
                          onClick={() => setActiveSubReport(key)}
                          style={{
                            padding: '8px 16px', borderRadius: 20, border: '1px solid var(--copper-bronze)',
                            background: activeSubReport === key ? 'var(--copper-bronze)' : 'white',
                            color: activeSubReport === key ? 'white' : 'var(--copper-bronze)',
                            cursor: 'pointer', fontWeight: 600, fontSize: 13
                          }}
                        >
                          {sub.date} • {sub.shiftName}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div ref={reportRef} className="print-document mobile-p-16 card glass-panel" style={{
                  padding: 40, minHeight: 800, width: 'max-content', minWidth: '100%',
                }}>
                  {reportLoading ? (
                    <div style={{ textAlign: 'center', padding: '80px 0', color: 'var(--slate)' }}>
                      <Loader2 className="animate-spin" style={{ margin: '0 auto 16px' }} />
                      <p>Generating report…</p>
                    </div>
                  ) : reportError ? (
                    <div style={{ textAlign: 'center', padding: '80px 0', color: '#b91c1c' }}>
                      <p style={{ fontWeight: 600 }}>Error loading report</p>
                      <p style={{ fontSize: 13 }}>{String((reportError as any)?.message || reportError)}</p>
                    </div>
                  ) : !filteredReportData?.data ? (
                    <div style={{ textAlign: 'center', padding: '80px 0', color: 'var(--ash)' }}>
                      <p>No report data available.</p>
                    </div>
                  ) : (
                    <>
                      {selectedReportType === 'IN_PROCESS' && (
                        activeSubReport === 'ALL' && subReports.length > 1 ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 36 }}>
                            {subReports.map((sub, sIdx) => {
                              const subResult = getSubReportData(sub);
                              if (!subResult.data) return null;
                              return (
                                <div key={`${sub.date}__${sub.shiftName}`}>
                                  <div className="hide-on-print" style={{
                                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                    padding: '10px 16px', background: 'var(--linen)', border: '1px solid var(--sand-dark)',
                                    borderRadius: 8, marginBottom: 14
                                  }}>
                                    <strong style={{ fontSize: 13, color: 'var(--midnight)' }}>
                                      Shift Report {sIdx + 1} of {subReports.length}: {sub.date} • {sub.shiftName}
                                    </strong>
                                  </div>
                                  <InProcessReportView
                                    data={subResult.data}
                                    config={{ ...reportConfig, activeApproval: subResult.matchedApproval }}
                                  />
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <InProcessReportView
                            data={filteredReportData.data}
                            config={{ ...reportConfig, activeApproval: filteredReportData.matchedApproval }}
                          />
                        )
                      )}
                      {selectedReportType === 'PIECE' && selectedGaugeId && (
                        <FirstLastPieceReportView gaugeId={selectedGaugeId} machineFilter={selectedMachineFilter} />
                      )}
                      {selectedReportType === 'PDIR' && (
                        !isInspectionDone && !showPdirPreview ? (
                          <div style={{
                            background: 'white',
                            border: '1px solid var(--silk)',
                            borderRadius: 12,
                            padding: '48px 32px',
                            textAlign: 'center',
                            maxWidth: 720,
                            margin: '30px auto',
                            boxShadow: '0 4px 16px rgba(0,0,0,0.03)'
                          }}>
                            <div style={{
                              width: 56, height: 56, borderRadius: '50%',
                              background: 'var(--linen)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                              margin: '0 auto 16px', color: 'var(--copper-bronze)'
                            }}>
                              <Lock size={28} />
                            </div>
                            <h2 style={{ fontSize: 19, fontWeight: 700, color: 'var(--charcoal)', marginBottom: 8 }}>
                              Pre-Dispatch Inspection Report (PDIR) Locked
                            </h2>
                            <p style={{ fontSize: 13, color: 'var(--slate)', maxWidth: 520, margin: '0 auto 24px', lineHeight: 1.5 }}>
                              PDIR is only released after all in-process inspections across all operations are completed.
                            </p>

                            {/* Operations breakdown */}
                            <div style={{
                              background: 'var(--bone-white)',
                              border: '1px solid var(--stone)',
                              borderRadius: 8,
                              padding: '16px 20px',
                              textAlign: 'left',
                              marginBottom: 24
                            }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, fontSize: 13, fontWeight: 600, color: 'var(--charcoal)' }}>
                                <span>Operations Inspection Progress</span>
                                <span style={{ color: 'var(--copper-bronze)' }}>
                                  {(reportData?.operations || []).filter(o => o.operationStatus === 'COMPLETED').length} of {reportData?.operations?.length || 0} Completed
                                </span>
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {reportData?.operations?.map((op, idx) => {
                                  const status = op.operationStatus || 'PENDING';
                                  const isOpCompleted = status === 'COMPLETED';
                                  const isOpInProgress = status === 'IN_PROGRESS';
                                  const statusLabel = isOpCompleted ? 'Completed' : (isOpInProgress ? 'In Progress' : 'Pending');
                                  const bg = isOpCompleted ? '#EBF4EE' : (isOpInProgress ? '#FEF3C7' : '#F3F4F6');
                                  const color = isOpCompleted ? '#166534' : (isOpInProgress ? '#92400E' : '#6B7280');
                                  return (
                                    <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, padding: '7px 12px', background: 'white', borderRadius: 6, border: '1px solid var(--silk)' }}>
                                      <span style={{ fontWeight: 600, color: 'var(--charcoal)' }}>
                                        {op.operationCode ? `${op.operationCode} - ` : (op.sequenceOrder != null ? `OP${op.sequenceOrder + 1} - ` : '')}{op.operationName}
                                      </span>
                                      <span style={{
                                        fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 10,
                                        background: bg,
                                        color: color
                                      }}>
                                        {statusLabel}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>

                            {/* Buttons */}
                            <div style={{ display: 'flex', justifyContent: 'center', gap: 12, flexWrap: 'wrap' }}>
                              <button
                                onClick={() => setSelectedReportType('IN_PROCESS')}
                                style={{
                                  padding: '9px 18px', borderRadius: 6, fontSize: 13, fontWeight: 600,
                                  border: '1px solid var(--stone)', background: 'white', color: 'var(--charcoal)', cursor: 'pointer'
                                }}
                              >
                                View In-Process Report
                              </button>
                              <button
                                onClick={() => setShowPdirPreview(true)}
                                style={{
                                  padding: '9px 18px', borderRadius: 6, fontSize: 13, fontWeight: 600,
                                  border: '1px solid var(--copper-bronze)', background: 'var(--linen)',
                                  color: 'var(--copper-bronze)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6
                                }}
                              >
                                <Eye size={15} /> Supervisor Preview (10 Samples)
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            {showPdirPreview && !isInspectionDone && (
                              <div className="hide-on-print" style={{
                                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                                padding: '10px 16px', background: '#FEF3C7', border: '1px solid #F59E0B',
                                borderRadius: 6, marginBottom: 16, color: '#92400E', fontSize: 12
                              }}>
                                <span>
                                  <strong>Supervisor Preview Mode:</strong> Showing draft PDIR sheet with 10 sample in-spec observations while in-process inspections are ongoing.
                                </span>
                                <button
                                  onClick={() => setShowPdirPreview(false)}
                                  style={{
                                    padding: '4px 10px', borderRadius: 4, background: 'white',
                                    border: '1px solid #F59E0B', color: '#92400E', fontSize: 11, fontWeight: 600, cursor: 'pointer'
                                  }}
                                >
                                  Return to Lock
                                </button>
                              </div>
                            )}
                            <PdirReportView
                              data={filteredReportData.data}
                              config={{ ...reportConfig, activeApproval: filteredReportData.matchedApproval }}
                              isDraftPreview={!isInspectionDone}
                            />
                          </>
                        )
                      )}
                      {/* {selectedReportType === 'LAYOUT' && <LayoutReportView data={filteredReportData} />} */}
                      {/* {selectedReportType === 'FAI' && <FaiReportView data={filteredReportData} />} */}
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
