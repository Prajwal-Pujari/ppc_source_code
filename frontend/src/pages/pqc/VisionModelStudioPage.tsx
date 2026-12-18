import React, { useEffect, useState, useCallback } from 'react';
import {
  Camera,
  Cpu,
  Play,
  Square,
  Upload,
  Trash2,
  RefreshCw,
  CheckCircle2,
  ShieldCheck,
  Sparkles,
  Layers,
  Server,
  Download,
  ArrowUpRight,
} from 'lucide-react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { useUiStore } from '@/store/uiStore';
import OpticalViewfinder from '@/components/vision/OpticalViewfinder';
import {
  DEFAULT_LOCAL_ENGINE_URL,
  DEFAULT_TARS_GPU_URL,
  getCameraEngineUrl,
  setCameraEngineUrl,
  getTrainingEngineUrl,
  setTrainingEngineUrl,
  fetchOpticalLive,
  fetchQuadCamerasLive,
  updateSlotCameraConfig,
  autoAttachOpticalCameras,
  fetchDatasetStats,
  fetchDatasetHealth,
  archiveLegacyDataset,
  fetchDatasetSamples,
  captureDatasetSample,
  uploadDatasetFiles,
  deleteDatasetSample,
  fetchTrainingStatus,
  startModelTraining,
  stopModelTraining,
  reloadVisionModel,
  syncDatasetLocalToRemote,
  deployModelRemoteToLocal,
} from '@/api/vision.api';
import type { OpticalLiveState, TrainingStatusResponse, DatasetHealthResponse } from '@/api/vision.api';

interface DatasetClassDef {
  id: string;
  label: string;
  subtitle: string;
  recommended: number;
  accent: string;
  isFullFrame?: boolean;
}

const DATASET_CLASSES: DatasetClassDef[] = [
  { id: 'thread_present', label: 'Thread Present', subtitle: 'M6 #3 & Flange Bore tapped threads (OK)', recommended: 120, accent: '#3A6B4A' },
  { id: 'thread_missing', label: 'Thread Missing', subtitle: 'Untapped / drilled smooth bore (NC Defect)', recommended: 100, accent: '#8B3A3A' },
  { id: 'hole_present', label: 'Hole Present', subtitle: 'Holset marking zone micro-holes #1 & #2 (OK)', recommended: 120, accent: '#3A6B4A' },
  { id: 'hole_missing', label: 'Hole Missing', subtitle: 'Missing / undrilled Holset micro-hole (NC Defect)', recommended: 100, accent: '#8B3A3A' },
  { id: 'wrong_part', label: 'Wrong Part (Anti-Spoof)', subtitle: 'Other components, hands, or foreign objects', recommended: 60, accent: '#C68B2F' },
  { id: 'background', label: 'Background', subtitle: 'Empty table, fixture, or non-feature metal', recommended: 60, accent: '#8C857D' },
  {
    id: 'part_reference',
    label: 'Part Reference (Full-Frame)',
    subtitle: 'Full Sabre Housing views for cosine anti-spoof lock',
    recommended: 30,
    accent: '#69403C',
    isFullFrame: true,
  },
];

export default function VisionModelStudioPage() {
  const setPageTitle = useUiStore((s: any) => s.setPageTitle);
  const [activeTab, setActiveTab] = useState<'dataset' | 'training'>('dataset');

  // Engine endpoints
  const [cameraUrl, setCameraUrlState] = useState(getCameraEngineUrl());
  const [trainUrl, setTrainUrlState] = useState(getTrainingEngineUrl());
  const [trainUrlInput, setTrainUrlInput] = useState(getTrainingEngineUrl());

  // Live optical stream state
  const [selectedCamera, setSelectedCamera] = useState<string>('CAM-1');
  const [quadSlots, setQuadSlots] = useState<Record<string, OpticalLiveState>>({});
  const [live, setLive] = useState<OpticalLiveState | null>(null);
  const [cameraOnline, setCameraOnline] = useState(false);
  const [cropSize, setCropSize] = useState(0); // 0 = Full Frame 100% (Capture == Train == Live)
  const [roiDrawMode, setRoiDrawMode] = useState(false);
  const [datasetHealth, setDatasetHealth] = useState<DatasetHealthResponse | null>(null);
  const syncedCamRef = React.useRef<string>('');

  // Dataset Studio state
  const [selectedClass, setSelectedClass] = useState<string>('thread_present');
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [samples, setSamples] = useState<{ filename: string; thumbnail: string }[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [studioNotice, setStudioNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // GPU Training Studio state
  const [trainOnline, setTrainOnline] = useState(false);
  const [trainStatus, setTrainStatus] = useState<TrainingStatusResponse | null>(null);
  const [arch, setArch] = useState('convnext_tiny');
  const [imageSize, setImageSize] = useState(512);
  const [epochs, setEpochs] = useState(25);
  const [batchSize, setBatchSize] = useState(24);
  const [learningRate, setLearningRate] = useState(0.0004);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  useEffect(() => {
    setPageTitle('AI Model Studio');
  }, [setPageTitle]);

  // Poll camera engine when on Dataset tab (all 4 hub slots!)
  useEffect(() => {
    if (activeTab !== 'dataset') return;
    let mounted = true;
    const poll = async () => {
      try {
        let data: OpticalLiveState;
        try {
          const quad = await fetchQuadCamerasLive(cameraUrl);
          if (!mounted) return;
          const slotMap = quad.slots || {};
          setQuadSlots(slotMap);
          data = slotMap[selectedCamera] || slotMap['CAM-1'] || (await fetchOpticalLive(cameraUrl));
        } catch {
          data = await fetchOpticalLive(cameraUrl);
        }
        if (!mounted) return;
        setLive(data);
        setCameraOnline(true);
        if (syncedCamRef.current !== selectedCamera && typeof data?.camera?.crop_box_size === 'number') {
          syncedCamRef.current = selectedCamera;
          setCropSize(data.camera.crop_box_size);
        }
      } catch {
        if (mounted) setCameraOnline(false);
      }
    };
    poll();
    const t = setInterval(poll, 450);
    return () => {
      mounted = false;
      clearInterval(t);
    };
  }, [activeTab, cameraUrl, selectedCamera]);

  const refreshDataset = useCallback(async () => {
    try {
      const [statsRes, samplesRes, healthRes] = await Promise.all([
        fetchDatasetStats(cameraUrl),
        fetchDatasetSamples(selectedClass, 36, cameraUrl),
        fetchDatasetHealth(cameraUrl).catch(() => null),
      ]);
      setCounts(statsRes.counts || {});
      setSamples(samplesRes.samples || []);
      if (healthRes) setDatasetHealth(healthRes);
    } catch {
      // Camera engine offline
    }
  }, [cameraUrl, selectedClass]);

  useEffect(() => {
    refreshDataset();
  }, [refreshDataset]);

  // Poll GPU training server status
  const pollTraining = useCallback(async () => {
    try {
      const st = await fetchTrainingStatus(trainUrl);
      setTrainStatus(st);
      setTrainOnline(true);
    } catch {
      setTrainOnline(false);
    }
  }, [trainUrl]);

  useEffect(() => {
    pollTraining();
    const isRunning = trainStatus?.status === 'TRAINING' || trainStatus?.status === 'INITIALIZING';
    const t = setInterval(pollTraining, isRunning ? 1200 : 3500);
    return () => clearInterval(t);
  }, [pollTraining, trainStatus?.status]);

  const handleCapture = async (count: number) => {
    setCapturing(true);
    setStudioNotice(null);
    try {
      const res = await captureDatasetSample(
        { class_name: selectedClass, count, interval_ms: 170, slot: selectedCamera },
        cameraUrl
      );
      setCounts(res.stats?.counts || {});
      await refreshDataset();
      setStudioNotice({ type: 'ok', text: `Captured ${res.count} high-resolution sample(s) from ${selectedCamera} into "${selectedClass}".` });
    } catch (err: any) {
      setStudioNotice({ type: 'err', text: err?.response?.data?.detail || err?.message || 'Capture failed.' });
    } finally {
      setCapturing(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    setCapturing(true);
    setStudioNotice(null);
    try {
      const res = await uploadDatasetFiles(selectedClass, Array.from(fileList), cameraUrl);
      setCounts(res.stats?.counts || {});
      await refreshDataset();
      setStudioNotice({ type: 'ok', text: `Uploaded ${res.count} image(s) into "${selectedClass}".` });
    } catch (err: any) {
      setStudioNotice({ type: 'err', text: err?.response?.data?.detail || 'Upload failed.' });
    } finally {
      setCapturing(false);
      e.target.value = '';
    }
  };

  const handleDeleteSample = async (filename: string) => {
    try {
      await deleteDatasetSample(selectedClass, filename, cameraUrl);
      await refreshDataset();
    } catch {
      // ignore
    }
  };

  const handleCropResize = async (val: number) => {
    setCropSize(val);
    setRoiDrawMode(false);
    try {
      await updateSlotCameraConfig(selectedCamera, { crop_box_size: val, clear_roi_rect: true }, cameraUrl);
    } catch {
      // ignore
    }
  };

  const handleCommitRoiRect = async (rect: [number, number, number, number]) => {
    setRoiDrawMode(false);
    setCropSize(0);
    try {
      await updateSlotCameraConfig(selectedCamera, { roi_rect: rect, crop_box_size: 0 }, cameraUrl);
      setStudioNotice({
        type: 'ok',
        text: `Locked custom Focus Zone on ${selectedCamera} (${Math.round(rect[2] * 100)}%×${Math.round(rect[3] * 100)}%). Capture & live AI will focus strictly inside this box.`,
      });
    } catch {
      setStudioNotice({ type: 'err', text: `Failed to save Focus Zone on ${selectedCamera}.` });
    }
  };

  const handleArchiveLegacyPhotos = async () => {
    setBusyAction('archive');
    setStudioNotice(null);
    try {
      const res = await archiveLegacyDataset(undefined, cameraUrl);
      await refreshDataset();
      setStudioNotice({
        type: 'ok',
        text:
          res.moved > 0
            ? `Safely archived ${res.moved} old pre-cabinet photo(s) (${res.archived_dates?.join(', ')}) into dataset_archive/. Your current cabinet photos are intact — ready to retrain!`
            : res.message || 'No legacy photos found to archive.',
      });
    } catch (err: any) {
      setStudioNotice({ type: 'err', text: err?.message || 'Failed to archive legacy dataset photos.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAutoAttachCamera = async () => {
    setStudioNotice(null);
    try {
      const res = await autoAttachOpticalCameras(cameraUrl);
      setStudioNotice({
        type: (res.attached_count ?? 0) > 0 ? 'ok' : 'err',
        text: res.message || `Detected ${res.bluefox_count} mvBlueFOX camera(s).`,
      });
    } catch {
      setStudioNotice({ type: 'err', text: 'Vision engine offline — start vision_engine.py on port 8050.' });
    }
  };

  const applyTrainServer = (url: string) => {
    const clean = setTrainingEngineUrl(url);
    setTrainUrlState(clean);
    setTrainUrlInput(clean);
    setStudioNotice(null);
  };

  const handleStartTraining = async () => {
    setBusyAction('start');
    setStudioNotice(null);
    try {
      await startModelTraining(
        { arch, image_size: imageSize, epochs, batch_size: batchSize, learning_rate: learningRate },
        trainUrl
      );
      await pollTraining();
    } catch (err: any) {
      setStudioNotice({ type: 'err', text: err?.response?.data?.detail || err?.message || 'Failed to launch training.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStopTraining = async () => {
    setBusyAction('stop');
    try {
      await stopModelTraining(trainUrl);
      await pollTraining();
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncDatasetToTars = async () => {
    setBusyAction('sync');
    setStudioNotice(null);
    try {
      const res = await syncDatasetLocalToRemote(cameraUrl, trainUrl);
      await pollTraining();
      setStudioNotice({ type: 'ok', text: `Synced ${res.extracted} dataset images from Local Camera to ${trainUrl}.` });
    } catch (err: any) {
      setStudioNotice({ type: 'err', text: err?.message || 'Dataset sync failed. Verify both servers are reachable.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeployToLocal = async () => {
    setBusyAction('deploy');
    setStudioNotice(null);
    try {
      if (trainUrl === cameraUrl) {
        await reloadVisionModel(cameraUrl);
        setStudioNotice({ type: 'ok', text: 'Reloaded latest trained model on local station.' });
      } else {
        const res = await deployModelRemoteToLocal(trainUrl, cameraUrl);
        setStudioNotice({
          type: 'ok',
          text: `Deployed ${res.deployed.join(', ')} from TARS GPU server and hot-reloaded local camera station.`,
        });
      }
    } catch (err: any) {
      setStudioNotice({ type: 'err', text: err?.message || 'Model deployment failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const selectedDef = DATASET_CLASSES.find((c) => c.id === selectedClass) || DATASET_CLASSES[0];
  const isTrainingActive = trainStatus?.status === 'TRAINING' || trainStatus?.status === 'INITIALIZING';
  const totalTrainableLocal = DATASET_CLASSES.filter((c) => !c.isFullFrame).reduce((sum, c) => sum + (counts[c.id] || 0), 0);
  const chartData = (trainStatus?.history || []).map((h) => ({
    epoch: `E${h.epoch}`,
    trainLoss: Number(h.train_loss?.toFixed(4) || 0),
    valLoss: Number(h.val_loss?.toFixed(4) || 0),
    trainAcc: Number(((h.train_acc || 0) * 100).toFixed(1)),
    valAcc: Number(((h.val_acc || 0) * 100).toFixed(1)),
  }));

  return (
    <div style={{ maxWidth: 1380, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Top Studio Header & Clean Segmented Tabs */}
      <div
        className="card"
        style={{
          padding: '16px 22px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 16,
          border: '1px solid var(--silk)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: 10,
              background: 'linear-gradient(135deg, var(--copper-bronze), var(--copper-dark))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'white',
            }}
          >
            <Cpu size={20} strokeWidth={1.75} />
          </div>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 600, color: 'var(--charcoal)', letterSpacing: '-0.02em', margin: 0 }}>
              AI Vision Model Studio
            </h2>
            <p style={{ fontSize: 12, color: 'var(--ash)', margin: '2px 0 0' }}>
              Capture High-Res Optical Samples · Train on RTX 5060 Ti · Deploy ONNX to Shop-Floor PC
            </p>
          </div>
        </div>

        {/* Segmented Mode Selector */}
        <div
          style={{
            display: 'inline-flex',
            background: 'var(--linen)',
            padding: 4,
            borderRadius: 10,
            border: '1px solid var(--silk)',
            gap: 4,
          }}
        >
          <button
            onClick={() => setActiveTab('dataset')}
            style={{
              padding: '8px 16px',
              borderRadius: 8,
              border: 'none',
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: activeTab === 'dataset' ? 600 : 500,
              background: activeTab === 'dataset' ? 'white' : 'transparent',
              color: activeTab === 'dataset' ? 'var(--charcoal)' : 'var(--slate)',
              boxShadow: activeTab === 'dataset' ? 'var(--shadow-card)' : 'none',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Camera size={14} color={activeTab === 'dataset' ? 'var(--copper-bronze)' : 'var(--ash)'} />
            Dataset Capture ({totalTrainableLocal})
          </button>
          <button
            onClick={() => setActiveTab('training')}
            style={{
              padding: '8px 16px',
              borderRadius: 8,
              border: 'none',
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: activeTab === 'training' ? 600 : 500,
              background: activeTab === 'training' ? 'white' : 'transparent',
              color: activeTab === 'training' ? 'var(--charcoal)' : 'var(--slate)',
              boxShadow: activeTab === 'training' ? 'var(--shadow-card)' : 'none',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Sparkles size={14} color={activeTab === 'training' ? 'var(--copper-bronze)' : 'var(--ash)'} />
            Live GPU Training
            {isTrainingActive && (
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--status-completed)' }} />
            )}
          </button>
        </div>
      </div>

      {studioNotice && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 10,
            fontSize: 13,
            fontWeight: 500,
            background: studioNotice.type === 'ok' ? 'var(--status-completed-bg)' : 'var(--status-rejected-bg)',
            color: studioNotice.type === 'ok' ? 'var(--status-completed)' : 'var(--status-rejected)',
            border: '1px solid currentColor',
          }}
        >
          {studioNotice.text}
        </div>
      )}

      {datasetHealth && datasetHealth.legacy_total > 0 && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 10,
            background: 'rgba(198, 139, 47, 0.1)',
            border: '1px solid rgba(198, 139, 47, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div style={{ fontSize: 12, color: 'var(--charcoal)', maxWidth: 920 }}>
            <strong>Dataset Hygiene Alert:</strong> Found{' '}
            <span className="font-mono" style={{ fontWeight: 700 }}>{datasetHealth.legacy_total}</span> older photo(s) from{' '}
            <span className="font-mono">{datasetHealth.legacy_dates.join(', ')}</span> mixed with current{' '}
            <span className="font-mono">{datasetHealth.latest_date}</span> cabinet captures. Mixing old macro close-ups with fixed cabinet shots confuses thread vs. untapped detection.
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busyAction !== null}
            onClick={handleArchiveLegacyPhotos}
            style={{ minHeight: 34, padding: '0 14px', fontSize: 12, whiteSpace: 'nowrap' }}
          >
            {busyAction === 'archive' ? 'Archiving...' : `Archive ${datasetHealth.legacy_total} Old Photos (Safe Backup)`}
          </button>
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 1: DATASET CAPTURE & CURATION                                  */}
      {/* ================================================================== */}
      {activeTab === 'dataset' && (
        <>
          <div className="grid-2-cols-tablet" style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 20, alignItems: 'start' }}>
            {/* Left: Live mvBlueFOX Optical Viewfinder + Capture Controls */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <OpticalViewfinder
                engineUrl={cameraUrl}
                live={live}
                engineOnline={cameraOnline}
                selectedCamera={selectedCamera}
                onSelectCamera={(cam) => {
                  setRoiDrawMode(false);
                  setSelectedCamera(cam);
                }}
                roiDrawMode={roiDrawMode}
                onCommitRoiRect={handleCommitRoiRect}
                cameraOptions={[
                  {
                    id: 'CAM-1',
                    label: `CAM-1${quadSlots['CAM-1']?.camera?.serial ? ` (${quadSlots['CAM-1'].camera.serial})` : ''}${quadSlots['CAM-1']?.camera?.connected ? ' ●' : ''}`,
                  },
                  {
                    id: 'CAM-2',
                    label: `CAM-2${quadSlots['CAM-2']?.camera?.serial ? ` (${quadSlots['CAM-2'].camera.serial})` : ''}${quadSlots['CAM-2']?.camera?.connected ? ' ●' : ''}`,
                  },
                  {
                    id: 'CAM-3',
                    label: `CAM-3${quadSlots['CAM-3']?.camera?.serial ? ` (${quadSlots['CAM-3'].camera.serial})` : ''}${quadSlots['CAM-3']?.camera?.connected ? ' ●' : ''}`,
                  },
                  {
                    id: 'CAM-4',
                    label: `CAM-4${quadSlots['CAM-4']?.camera?.serial ? ` (${quadSlots['CAM-4'].camera.serial})` : ''}${quadSlots['CAM-4']?.camera?.connected ? ' ●' : ''}`,
                  },
                ]}
                checkpointLabel={selectedDef.isFullFrame ? 'FULL-FRAME PART FINGERPRINT' : `CAPTURE ROI · ${selectedDef.label}`}
                minHeight={480}
                footerSlot={
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <span className="font-mono" style={{ fontSize: 11, color: '#C4BDB2' }}>
                      FRAME {cropSize <= 0 ? 'FULL (100%)' : `${cropSize}px`}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={1200}
                      step={40}
                      value={cropSize}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        handleCropResize(raw <= 120 ? 0 : Math.max(240, raw));
                      }}
                      style={{ width: 120, accentColor: '#C49590' }}
                    />
                    {[
                      { val: 0, label: 'Full' },
                      { val: 480, label: '480' },
                      { val: 720, label: '720' },
                      { val: 960, label: '960' },
                    ].map((preset) => (
                      <button
                        key={preset.val}
                        onClick={() => handleCropResize(preset.val)}
                        className="font-mono"
                        style={{
                          padding: '3px 7px',
                          borderRadius: 5,
                          fontSize: 10,
                          cursor: 'pointer',
                          border: cropSize === preset.val ? '1px solid #C49590' : '1px solid rgba(255,255,255,0.14)',
                          background: cropSize === preset.val ? 'rgba(196, 149, 144, 0.22)' : 'rgba(255,255,255,0.05)',
                          color: cropSize === preset.val ? '#F5F2ED' : '#A9A297',
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setRoiDrawMode((v) => !v)}
                      className="font-mono"
                      title="Draw a custom Focus Box directly over the thread or micro-hole for this camera"
                      style={{
                        padding: '3px 9px',
                        borderRadius: 5,
                        fontSize: 10,
                        cursor: 'pointer',
                        border: roiDrawMode ? '1px solid #F6C177' : '1px solid rgba(196, 149, 144, 0.5)',
                        background: roiDrawMode ? 'rgba(246, 193, 119, 0.25)' : 'rgba(255,255,255,0.06)',
                        color: roiDrawMode ? '#FFE9C7' : '#F5F2ED',
                      }}
                    >
                      {roiDrawMode ? 'Cancel Draw' : live?.camera?.roi_rect ? 'Redraw Focus Zone' : 'Set Focus Zone'}
                    </button>
                    {live?.camera?.roi_rect && (
                      <button
                        type="button"
                        onClick={() => handleCropResize(0)}
                        className="font-mono"
                        title="Reset this camera back to Full Frame 100%"
                        style={{
                          padding: '3px 8px',
                          borderRadius: 5,
                          fontSize: 10,
                          cursor: 'pointer',
                          border: '1px solid rgba(255,255,255,0.2)',
                          background: 'rgba(255,255,255,0.06)',
                          color: '#C4BDB2',
                        }}
                      >
                        Reset Full
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleAutoAttachCamera}
                      className="font-mono"
                      title="Detect newly plugged-in mvBlueFOX cameras and attach automatically"
                      style={{
                        padding: '3px 9px',
                        borderRadius: 5,
                        fontSize: 10,
                        cursor: 'pointer',
                        border: '1px solid rgba(196, 149, 144, 0.5)',
                        background: 'rgba(105, 64, 60, 0.35)',
                        color: '#F5F2ED',
                      }}
                    >
                      Detect Camera
                    </button>
                  </div>
                }
              />

              {/* Capture Trigger Bar */}
              <div
                className="card"
                style={{
                  padding: 16,
                  border: '1px solid var(--silk)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 12,
                }}
              >
                <div>
                  <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', textTransform: 'uppercase' }}>
                    Active Capture Bucket
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)' }}>
                    {selectedDef.label}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    className="btn btn-primary"
                    disabled={capturing || !cameraOnline}
                    onClick={() => handleCapture(1)}
                    style={{ minHeight: 40, gap: 6 }}
                  >
                    <Camera size={15} /> Capture Single
                  </button>
                  <button
                    className="btn btn-secondary"
                    disabled={capturing || !cameraOnline}
                    onClick={() => handleCapture(10)}
                    style={{ minHeight: 40, gap: 6 }}
                  >
                    <Layers size={15} color="var(--copper-bronze)" /> Auto-Burst x10
                  </button>
                  <label
                    className="btn btn-secondary"
                    style={{ minHeight: 40, gap: 6, cursor: 'pointer', margin: 0 }}
                  >
                    <Upload size={14} /> Upload
                    <input type="file" accept="image/*" multiple hidden onChange={handleFileUpload} />
                  </label>
                </div>
              </div>
            </div>

            {/* Right: 7 Precision Dataset Class Buckets */}
            <div className="card" style={{ padding: 20, border: '1px solid var(--silk)', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span className="font-mono" style={{ fontSize: 11, fontWeight: 600, color: 'var(--ash)', letterSpacing: '0.06em' }}>
                  CLASS TAXONOMY & ANTI-SPOOF LOCK
                </span>
                <button
                  onClick={refreshDataset}
                  style={{ background: 'none', border: 'none', color: 'var(--copper-bronze)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}
                >
                  <RefreshCw size={13} /> Refresh
                </button>
              </div>

              {DATASET_CLASSES.map((cls) => {
                const count = counts[cls.id] || 0;
                const pct = Math.min(100, Math.round((count / cls.recommended) * 100));
                const active = selectedClass === cls.id;

                return (
                  <div
                    key={cls.id}
                    onClick={() => setSelectedClass(cls.id)}
                    style={{
                      padding: '12px 14px',
                      borderRadius: 10,
                      cursor: 'pointer',
                      background: active ? 'white' : 'var(--bone-white)',
                      border: active ? '1.5px solid var(--copper-bronze)' : '1px solid var(--silk)',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: cls.accent }} />
                        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--charcoal)' }}>{cls.label}</span>
                      </div>
                      <span className="font-mono" style={{ fontSize: 12, fontWeight: 600, color: count >= 20 ? 'var(--status-completed)' : 'var(--slate)' }}>
                        {count} <span style={{ color: 'var(--ash)', fontWeight: 400 }}>/ {cls.recommended}</span>
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ash)', marginTop: 3 }}>{cls.subtitle}</div>
                    <div style={{ marginTop: 8, height: 4, borderRadius: 2, background: 'var(--linen)', overflow: 'hidden' }}>
                      <div style={{ width: `${pct}%`, height: '100%', background: cls.accent, transition: 'width 0.3s ease' }} />
                    </div>
                  </div>
                );
              })}

              {/* Quick Local Camera URL setter */}
              <div style={{ marginTop: 6, paddingTop: 12, borderTop: '1px solid var(--silk)', display: 'flex', gap: 8, alignItems: 'center' }}>
                <span className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>CAMERA:</span>
                <input
                  className="input input-mono"
                  value={cameraUrl}
                  onChange={(e) => {
                    setCameraUrlState(e.target.value);
                    setCameraEngineUrl(e.target.value);
                  }}
                  style={{ minHeight: 32, fontSize: 11, padding: '0 8px' }}
                />
              </div>
            </div>
          </div>

          {/* Sample Gallery for Selected Class */}
          <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                  Captured Samples — {selectedDef.label}
                </h3>
                <div style={{ fontSize: 12, color: 'var(--ash)' }}>
                  Showing latest {samples.length} of {counts[selectedClass] || 0} images. Delete blurry or mislabeled crops before training.
                </div>
              </div>
              <button className="btn btn-primary" onClick={() => setActiveTab('training')} style={{ minHeight: 38, gap: 6 }}>
                Proceed to GPU Training <ArrowUpRight size={15} />
              </button>
            </div>

            {samples.length === 0 ? (
              <div style={{ padding: 36, textAlign: 'center', color: 'var(--ash)', background: 'var(--bone-white)', borderRadius: 10, border: '1px dashed var(--stone)' }}>
                No samples captured in <span className="font-mono">{selectedClass}</span> yet. Position the Sabre housing under the mvBlueFOX camera and click Capture.
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 12 }}>
                {samples.map((s) => (
                  <div
                    key={s.filename}
                    style={{
                      position: 'relative',
                      borderRadius: 8,
                      overflow: 'hidden',
                      border: '1px solid var(--silk)',
                      background: '#131210',
                    }}
                  >
                    <img src={s.thumbnail} alt={s.filename} style={{ width: '100%', aspectRatio: '1/1', objectFit: 'cover', display: 'block' }} />
                    <button
                      onClick={() => handleDeleteSample(s.filename)}
                      title="Delete sample"
                      style={{
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        width: 24,
                        height: 24,
                        borderRadius: 6,
                        background: 'rgba(18, 17, 15, 0.78)',
                        border: '1px solid rgba(255,255,255,0.16)',
                        color: '#F87171',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {/* ================================================================== */}
      {/* TAB 2: LIVE GPU TRAINING STUDIO (TARS RTX 5060 Ti / LOCAL)         */}
      {/* ================================================================== */}
      {activeTab === 'training' && (
        <>
          {/* GPU Server Target + Hyperparameter Control Bar */}
          <div className="card" style={{ padding: 20, border: '1px solid var(--silk)', display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <Server size={16} color="var(--copper-bronze)" />
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--charcoal)' }}>Training Compute Server:</span>
                <button
                  className={trainUrl === DEFAULT_LOCAL_ENGINE_URL ? 'btn btn-primary' : 'btn btn-secondary'}
                  onClick={() => applyTrainServer(DEFAULT_LOCAL_ENGINE_URL)}
                  style={{ minHeight: 32, padding: '0 12px', fontSize: 12 }}
                >
                  Local PC
                </button>
                <button
                  className={trainUrl === DEFAULT_TARS_GPU_URL ? 'btn btn-primary' : 'btn btn-secondary'}
                  onClick={() => applyTrainServer(DEFAULT_TARS_GPU_URL)}
                  style={{ minHeight: 32, padding: '0 12px', fontSize: 12 }}
                >
                  TARS RTX 5060 Ti
                </button>
                <input
                  className="input input-mono"
                  value={trainUrlInput}
                  onChange={(e) => setTrainUrlInput(e.target.value)}
                  onBlur={() => applyTrainServer(trainUrlInput)}
                  style={{ width: 220, minHeight: 32, fontSize: 12 }}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span
                  className="badge"
                  style={{
                    background: trainOnline ? 'var(--status-completed-bg)' : 'var(--status-rejected-bg)',
                    color: trainOnline ? 'var(--status-completed)' : 'var(--status-rejected)',
                  }}
                >
                  {trainOnline
                    ? `${trainStatus?.gpu.device_name || 'READY'}${trainStatus?.gpu.cuda_available ? ` · ${trainStatus.gpu.vram_total_gb}GB VRAM` : ''}`
                    : 'SERVER OFFLINE'}
                </span>
              </div>
            </div>

            {/* Cross-machine workflow bar when TARS is selected */}
            {trainUrl !== cameraUrl && (
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 8,
                  background: 'var(--bone-white)',
                  border: '1px solid var(--stone)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 12, color: 'var(--slate)' }}>
                  Remote GPU Workflow: Sync samples from <span className="font-mono">{cameraUrl}</span> → Train on{' '}
                  <span className="font-mono">{trainUrl}</span> → Deploy ONNX model back to local camera PC.
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    className="btn btn-secondary"
                    disabled={busyAction !== null}
                    onClick={handleSyncDatasetToTars}
                    style={{ minHeight: 34, padding: '0 12px', fontSize: 12, gap: 6 }}
                  >
                    <Upload size={13} /> {busyAction === 'sync' ? 'Syncing...' : '1. Push Dataset to TARS'}
                  </button>
                  <button
                    className="btn btn-secondary"
                    disabled={busyAction !== null || isTrainingActive}
                    onClick={handleDeployToLocal}
                    style={{ minHeight: 34, padding: '0 12px', fontSize: 12, gap: 6 }}
                  >
                    <Download size={13} /> {busyAction === 'deploy' ? 'Deploying...' : '3. Deploy ONNX to Local PC'}
                  </button>
                </div>
              </div>
            )}

            {/* Hyperparameters + Launch */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, alignItems: 'end' }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--ash)', marginBottom: 4 }}>Backbone</label>
                <select className="input" value={arch} onChange={(e) => setArch(e.target.value)} disabled={isTrainingActive} style={{ minHeight: 38 }}>
                  <option value="convnext_tiny">ConvNeXt-Tiny (Industrial Thread/Hole Pro)</option>
                  <option value="convnext_small">ConvNeXt-Small (Max Precision · RTX 5060 Ti)</option>
                  <option value="efficientnet_b2">EfficientNet-B2 (Balanced)</option>
                  <option value="mobilenet_v2">MobileNetV2 (Ultra-Fast CPU)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--ash)', marginBottom: 4 }}>Resolution</label>
                <select className="input input-mono" value={imageSize} onChange={(e) => setImageSize(Number(e.target.value))} disabled={isTrainingActive} style={{ minHeight: 38 }}>
                  <option value={512}>512 x 512 px (Best Thread &amp; Micro-Hole)</option>
                  <option value={384}>384 x 384 px (High Detail)</option>
                  <option value={320}>320 x 320 px (Balanced)</option>
                  <option value={224}>224 x 224 px (Fastest CPU)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--ash)', marginBottom: 4 }}>Epochs</label>
                <input type="number" className="input input-mono" min={5} max={100} value={epochs} onChange={(e) => setEpochs(Number(e.target.value))} disabled={isTrainingActive} style={{ minHeight: 38 }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--ash)', marginBottom: 4 }}>Batch Size</label>
                <input type="number" className="input input-mono" min={4} max={128} value={batchSize} onChange={(e) => setBatchSize(Number(e.target.value))} disabled={isTrainingActive} style={{ minHeight: 38 }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--ash)', marginBottom: 4 }}>Learning Rate</label>
                <input type="number" step="0.0001" className="input input-mono" value={learningRate} onChange={(e) => setLearningRate(Number(e.target.value))} disabled={isTrainingActive} style={{ minHeight: 38 }} />
              </div>
              <div>
                {!isTrainingActive ? (
                  <button
                    className="btn btn-primary"
                    disabled={!trainOnline || busyAction !== null}
                    onClick={handleStartTraining}
                    style={{ width: '100%', minHeight: 38, gap: 6 }}
                  >
                    <Play size={15} /> Start Training
                  </button>
                ) : (
                  <button
                    className="btn btn-danger"
                    disabled={busyAction !== null}
                    onClick={handleStopTraining}
                    style={{ width: '100%', minHeight: 38, gap: 6 }}
                  >
                    <Square size={14} /> Stop Safely
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Live Training KPI Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
            <div className="card" style={{ padding: 16, border: '1px solid var(--silk)' }}>
              <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', textTransform: 'uppercase' }}>Training State</div>
              <div style={{ fontSize: 18, fontWeight: 700, color: isTrainingActive ? 'var(--copper-bronze)' : 'var(--charcoal)', marginTop: 4 }}>
                {trainStatus?.status || 'IDLE'}
              </div>
              <div className="font-mono" style={{ fontSize: 11, color: 'var(--ash)', marginTop: 2 }}>
                Epoch {trainStatus?.current_epoch || 0} / {trainStatus?.total_epochs || epochs}
              </div>
            </div>

            <div className="card" style={{ padding: 16, border: '1px solid var(--silk)' }}>
              <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', textTransform: 'uppercase' }}>Best Val Accuracy</div>
              <div className="font-mono" style={{ fontSize: 22, fontWeight: 700, color: 'var(--status-completed)', marginTop: 4 }}>
                {((trainStatus?.best_val_acc || 0) * 100).toFixed(1)}%
              </div>
              <div className="font-mono" style={{ fontSize: 11, color: 'var(--ash)', marginTop: 2 }}>
                Best at Epoch {trainStatus?.best_epoch || 0}
              </div>
            </div>

            <div className="card" style={{ padding: 16, border: '1px solid var(--silk)' }}>
              <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', textTransform: 'uppercase' }}>Throughput & VRAM</div>
              <div className="font-mono" style={{ fontSize: 18, fontWeight: 700, color: 'var(--charcoal)', marginTop: 4 }}>
                {Math.round(trainStatus?.throughput_ips || 0)} img/s
              </div>
              <div className="font-mono" style={{ fontSize: 11, color: 'var(--ash)', marginTop: 2 }}>
                VRAM {trainStatus?.gpu?.vram_used_gb || 0} / {trainStatus?.gpu?.vram_total_gb || 0} GB
              </div>
            </div>

            <div className="card" style={{ padding: 16, border: '1px solid var(--silk)' }}>
              <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', textTransform: 'uppercase' }}>Edge Deployment</div>
              <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                {trainStatus?.onnx_exported || trainStatus?.model?.onnx_available ? (
                  <>
                    <CheckCircle2 size={16} color="var(--status-completed)" /> ONNX Ready
                  </>
                ) : (
                  'Pending Export'
                )}
              </div>
              <div className="font-mono" style={{ fontSize: 11, color: 'var(--ash)', marginTop: 3 }}>
                Part Lock: {trainStatus?.part_fingerprint?.enabled ? `ON (${trainStatus.part_fingerprint.count} refs)` : 'Pending refs'}
              </div>
            </div>
          </div>

          {trainStatus?.error && (
            <div style={{ padding: 14, borderRadius: 10, background: 'var(--status-rejected-bg)', color: 'var(--status-rejected)', fontSize: 13 }}>
              {trainStatus.error}
            </div>
          )}

          {/* Live Recharts Loss & Accuracy Curves */}
          <div className="grid-2-cols-tablet" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
            <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
              <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 14 }}>
                Training vs Validation Loss
              </h3>
              <div style={{ width: '100%', height: 240 }}>
                <ResponsiveContainer>
                  <LineChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E8E2D9" />
                    <XAxis dataKey="epoch" tick={{ fontSize: 11, fill: '#8C857D' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#8C857D' }} />
                    <Tooltip />
                    <Legend />
                    <Line type="monotone" dataKey="trainLoss" name="Train Loss" stroke="#69403C" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="valLoss" name="Val Loss" stroke="#8B3A3A" strokeWidth={2} dot={{ r: 3 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
              <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 14 }}>
                Training vs Validation Accuracy (%)
              </h3>
              <div style={{ width: '100%', height: 240 }}>
                <ResponsiveContainer>
                  <LineChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E8E2D9" />
                    <XAxis dataKey="epoch" tick={{ fontSize: 11, fill: '#8C857D' }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#8C857D' }} />
                    <Tooltip />
                    <Legend />
                    <Line type="monotone" dataKey="trainAcc" name="Train Acc %" stroke="#4A6FA5" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="valAcc" name="Val Acc %" stroke="#3A6B4A" strokeWidth={2.5} dot={{ r: 3 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Live Grad-CAM Attention Heatmaps */}
          {(trainStatus?.gradcam_samples?.length || 0) > 0 && (
            <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
                <ShieldCheck size={16} color="var(--copper-bronze)" />
                <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                  Grad-CAM Attention Heatmaps — Verifying Where the Neural Network Looks
                </h3>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 14 }}>
                {trainStatus!.gradcam_samples.map((g, i) => (
                  <div key={i} style={{ borderRadius: 10, overflow: 'hidden', border: '1px solid var(--silk)', background: 'white' }}>
                    <img src={g.image} alt={g.true_label} style={{ width: '100%', aspectRatio: '1/1', objectFit: 'cover', display: 'block' }} />
                    <div className="font-mono" style={{ padding: '8px 10px', fontSize: 10, color: 'var(--slate)' }}>
                      <div>T: {g.true_label}</div>
                      <div style={{ color: g.true_label === g.pred_label ? 'var(--status-completed)' : 'var(--status-rejected)', fontWeight: 600 }}>
                        P: {g.pred_label} ({Math.round(g.confidence * 100)}%)
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Validation Gallery + Augmented Batch Preview */}
          <div className="grid-2-cols-tablet" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
            <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
              <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 12 }}>
                Validation Predictions Gallery (Mistakes Highlighted First)
              </h3>
              {(trainStatus?.val_gallery?.length || 0) === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--ash)', fontSize: 12 }}>
                  Validation predictions will stream live after Epoch 1 completes.
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 12 }}>
                  {trainStatus!.val_gallery.map((v, i) => (
                    <div
                      key={i}
                      style={{
                        borderRadius: 8,
                        overflow: 'hidden',
                        border: `1.5px solid ${v.correct ? 'var(--status-completed)' : 'var(--status-rejected)'}`,
                        background: 'white',
                      }}
                    >
                      <img src={v.image} alt={v.true_label} style={{ width: '100%', aspectRatio: '1/1', objectFit: 'cover', display: 'block' }} />
                      <div className="font-mono" style={{ padding: '6px 7px', fontSize: 9.5, lineHeight: 1.35 }}>
                        <div style={{ color: 'var(--ash)' }}>{v.true_label}</div>
                        <div style={{ color: v.correct ? 'var(--status-completed)' : 'var(--status-rejected)', fontWeight: 700 }}>
                          {v.pred_label} {Math.round(v.confidence * 100)}%
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
              <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 12 }}>
                Live Augmented Training Batch Preview
              </h3>
              {(trainStatus?.augmented_samples?.length || 0) === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--ash)', fontSize: 12 }}>
                  Real-time lighting, rotation, and scale augmentations appear here once training starts.
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 12 }}>
                  {trainStatus!.augmented_samples.map((a, i) => (
                    <div key={i} style={{ borderRadius: 8, overflow: 'hidden', border: '1px solid var(--silk)', background: 'white' }}>
                      <img src={a.image} alt={a.label} style={{ width: '100%', aspectRatio: '1/1', objectFit: 'cover', display: 'block' }} />
                      <div className="font-mono" style={{ padding: '6px 7px', fontSize: 10, color: 'var(--slate)' }}>
                        {a.label}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Per-Class Metrics & Confusion Matrix */}
          {(trainStatus?.per_class_metrics?.length || 0) > 0 && (
            <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
              <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 12 }}>
                Per-Class Precision, Recall & F1 Score
              </h3>
              <div className="table-container" style={{ boxShadow: 'none', border: '1px solid var(--silk)' }}>
                <table>
                  <thead>
                    <tr>
                      <th>Class</th>
                      <th>Support</th>
                      <th>Precision</th>
                      <th>Recall</th>
                      <th>F1 Score</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trainStatus!.per_class_metrics.map((m) => (
                      <tr key={m.class_name}>
                        <td className="font-mono" style={{ fontWeight: 600, color: 'var(--charcoal)' }}>{m.class_name}</td>
                        <td className="font-mono">{m.support}</td>
                        <td className="font-mono">{(m.precision * 100).toFixed(1)}%</td>
                        <td className="font-mono">{(m.recall * 100).toFixed(1)}%</td>
                        <td className="font-mono" style={{ fontWeight: 600, color: 'var(--status-completed)' }}>{(m.f1 * 100).toFixed(1)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Compact Live Training Telemetry Console */}
          {(trainStatus?.log_lines?.length || 0) > 0 && (
            <div className="card" style={{ padding: 18, border: '1px solid var(--silk)' }}>
              <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', textTransform: 'uppercase', marginBottom: 8 }}>
                Live Training Console
              </div>
              <pre
                className="font-mono"
                style={{
                  background: '#161513',
                  color: '#E5DFD5',
                  padding: 14,
                  borderRadius: 10,
                  fontSize: 11,
                  lineHeight: 1.55,
                  maxHeight: 200,
                  overflowY: 'auto',
                  margin: 0,
                }}
              >
                {trainStatus!.log_lines.join('\n')}
              </pre>
            </div>
          )}
        </>
      )}
    </div>
  );
}
