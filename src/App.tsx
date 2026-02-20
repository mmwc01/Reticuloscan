import React, { useState, useRef, useCallback, useEffect } from "react";
import { COLORS } from "./lib/colors";
import { MAX_SLIDES } from "./lib/constants";
import { Slide, slideStats } from "./lib/slideMath";
import { detectReticsWithCV } from "./lib/cvDetect";

function makeSlide(id: number, dataUrl: string, mimeType: string, fileName: string): Slide {
  return {
    id,
    dataUrl,
    mimeType,
    fileName,
    cells: [],
    analyzed: false,
    loading: false,
    manualRbcCount: ""
  };
}

// --- OpenCV (browser-only) helpers ---
function waitForOpenCV(timeoutMs = 15000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      // @ts-ignore
      if (window.cv && window.cv.Mat && window.cv.HoughCircles) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error("OpenCV failed to load (timeout)."));
      setTimeout(tick, 50);
    };
    tick();
  });
}


function extractBlueFrac(notes?: string) {
  // notes looks like: "OpenCV blueFrac=0.0123 r=45.6"
  if (!notes) return null;
  const m = notes.match(/blueFrac=([0-9.]+)/);
  if (!m) return null;
  const v = parseFloat(m[1]);
  if (Number.isNaN(v)) return null;
  return v;
}

function formatCellLabel(cell: any) {
  const base = cell.type === "reticulocyte" ? "Reticulocyte" : "RBC";
  return cell.removed ? `${base} (excluded)` : base;
}

function RadiusPreview({ r }: { r: number }) {
    const size = Math.max(8, Math.min(r * 2, 80)); 
    // clamp so UI doesn’t explode
  
    return (
      <div
        style={{
          width: size,
          height: size,
          borderRadius: "50%",
          border: "2px solid rgba(255,255,255,0.9)",
          background: "rgba(0,0,0,0.65)",
          boxShadow: "0 0 6px rgba(0,0,0,0.6)",
          marginLeft: 8,
          flexShrink: 0
        }}
      />
    );
  }

export default function App() {
  const [slides, setSlides] = useState<Slide[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [mode, setMode] = useState<"view" | "add" | "remove">("view");
  const [hoveredCell, setHoveredCell] = useState<number | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addType, setAddType] = useState<"reticulocyte" | "rbc">("reticulocyte");

  // OpenCV tuning (global for demo)
  const [cvMinRadius, setCvMinRadius] = useState(12);
  const [cvMaxRadius, setCvMaxRadius] = useState(60);
  const [cvBlueThreshold, setCvBlueThreshold] = useState(0.008);  // new default
  const [cvSpeckleK, setCvSpeckleK] = useState(3.2);
  const [cvLapVarMin, setCvLapVarMin] = useState(18);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const nextId = useRef(1);

  // OpenCV reads from a real <img>
  const imgRef = useRef<HTMLImageElement | null>(null);

  const activeSlide = slides.find(s => s.id === activeId) ?? null;

  const updateSlide = useCallback((id: number, patch: Partial<Slide>) => {
    setSlides(prev => prev.map(s => (s.id === id ? { ...s, ...patch } : s)));
  }, []);

  // Preload OpenCV so first analyze is faster
  useEffect(() => {
    waitForOpenCV().catch(() => {});
  }, []);

  const addFiles = useCallback(
    (files: FileList | null) => {
      if (!files) return;
      const remaining = MAX_SLIDES - slides.length;
      if (remaining <= 0) return;

      const toAdd = Array.from(files).slice(0, remaining);

      toAdd.forEach(file => {
        if (!file.type.startsWith("image/")) return;
        const mime = file.type === "image/png" ? "image/png" : "image/jpeg";
        const id = nextId.current++;

        const reader = new FileReader();
        reader.onload = e => {
          const dataUrl = String(e.target?.result || "");
          const slide = makeSlide(id, dataUrl, mime, file.name);

          setSlides(prev => {
            const updated = [...prev, slide];
            if (prev.length === 0) setActiveId(id);
            return updated;
          });
        };
        reader.readAsDataURL(file);
      });
    },
    [slides.length]
  );

  const analyzeSlide = useCallback(
    async (id: number, skipActiveCheck = false) => {
      const slide = slides.find(s => s.id === id);
      if (!slide) return;

      updateSlide(id, { loading: true, analyzed: false, cells: [] });
      setError(null);
      setHoveredCell(null);
      setHoverPos(null);
      await new Promise(r => setTimeout(r, 50));

      try {
        if (!skipActiveCheck && activeId !== id) {
          setActiveId(id);
          throw new Error("Switched to requested slide. Click ANALYZE again.");
        }

        if (!imgRef.current) {
          throw new Error("Image not ready yet. Try again in a second.");
        }

        const rawCells = await detectReticsWithCV(imgRef.current, {
            minRadius: cvMinRadius,
            maxRadius: cvMaxRadius,
            blueThreshold: cvBlueThreshold,
            speckleK: cvSpeckleK,
            lapVarMin: cvLapVarMin,
          });

        const cells = rawCells.map(c => ({ ...c, id: Date.now() + Math.random(), removed: false }));

        updateSlide(id, {
          cells,
          analyzed: true,
          loading: false
        });
      } catch (e: any) {
        updateSlide(id, { loading: false });
        setError(`Slide ${id}: ${e?.message || "Analysis failed"}`);
      }
    },
    [slides, updateSlide, cvMinRadius, cvMaxRadius, cvBlueThreshold, cvSpeckleK, cvLapVarMin, activeId]
  );

  const toggleCell = (cellId: number) => {
    if (!activeSlide) return;
    updateSlide(activeSlide.id, {
      cells: activeSlide.cells.map(c => (c.id === cellId ? { ...c, removed: !c.removed } : c))
    });
  };

  const handleOverlayClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!activeSlide?.analyzed || mode !== "add") return;
  
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
  
    updateSlide(activeSlide.id, {
      cells: [
        ...activeSlide.cells,
        {
          id: Date.now(),
          type: addType, // ✅ reticulocyte OR rbc
          x,
          y,
          confidence: 1,
          notes: `Manually added (${addType})`,
          removed: false
        }
      ]
    });
  };

  // Aggregate totals
  const analyzedSlides = slides.filter(s => s.analyzed);
  const totalReticAll = analyzedSlides.reduce((sum, s) => sum + slideStats(s).reticCount, 0);
  const totalDenomAll = analyzedSlides.reduce((sum, s) => sum + slideStats(s).totalForPct, 0);
  const totalPctAll = totalDenomAll > 0 ? ((totalReticAll / totalDenomAll) * 100).toFixed(1) : "—";

  // Tooltip content
  const hoveredCellData =
    hoveredCell !== null && activeSlide ? activeSlide.cells.find(c => c.id === hoveredCell) ?? null : null;

    return (
        <>
        <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
        <div style={{ minHeight: "100vh", background: COLORS.bg, color: COLORS.text, fontFamily: "monospace",
          cursor: slides.some(s => s.loading) ? "wait" : "default"
        }}>
      <header
        style={{
          padding: "12px 16px",
          borderBottom: `1px solid ${COLORS.border}`,
          display: "flex",
          justifyContent: "space-between",
          background: COLORS.surface
        }}
      >
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: 10,
              background: `linear-gradient(135deg, ${COLORS.accent}, ${COLORS.reticulocyte})`,
              display: "flex",
              alignItems: "center",
              justifyContent: "center"
            }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <circle cx="10" cy="10" r="5.2" stroke={COLORS.bg} strokeWidth="2.2" />
              <circle cx="10" cy="10" r="2.1" fill={COLORS.bg} opacity="0.9" />
              <path d="M13.8 13.8L20 20" stroke={COLORS.bg} strokeWidth="2.2" strokeLinecap="round" />
              <path
                d="M6.6 10.1l1.6 1.6M8.2 10.1l-1.6 1.6"
                stroke={COLORS.bg}
                strokeWidth="1.8"
                strokeLinecap="round"
                opacity="0.9"
              />
            </svg>
          </div>
          <div>
            <div style={{ fontWeight: 800, letterSpacing: 2, color: COLORS.accent }}>
              RETICULO<span style={{ color: COLORS.reticulocyte }}>SCAN</span>
            </div>
            <div style={{ fontSize: 10, color: COLORS.textMuted, letterSpacing: 2 }}>
              SMEAR ANALYZER (OpenCV Free)
            </div>
          </div>
        </div>

        {analyzedSlides.length > 0 && (
            <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
                <div>
                    <div style={{ fontSize: 18, color: COLORS.reticulocyte, fontWeight: 800 }}>{totalReticAll}</div>
                    <div style={{ fontSize: 10, color: COLORS.textMuted }}>TOTAL RETICS</div>
                </div>
                <div>
                    <div style={{ fontSize: 18, color: COLORS.accent, fontWeight: 800 }}>{totalDenomAll}</div>
                    <div style={{ fontSize: 10, color: COLORS.textMuted }}>TOTAL RBCs</div>
                </div>
                <div>
                    <div style={{ fontSize: 18, color: COLORS.accent, fontWeight: 800 }}>{totalPctAll}%</div>
                    <div style={{ fontSize: 10, color: COLORS.textMuted }}>RETIC %</div>
                </div>
            </div>
            )}
      </header>

      <div style={{ display: "flex" }}>
        {/* Left: slides */}
        <aside style={{ width: 280, borderRight: `1px solid ${COLORS.border}`, background: COLORS.surface }}>
          <div style={{ padding: 16 }}>
            <button
              onClick={() => fileInputRef.current?.click()}
              style={{
                width: "100%",
                padding: 10,
                borderRadius: 8,
                border: `1px dashed ${COLORS.border}`,
                background: "transparent",
                color: COLORS.textMuted,
                cursor: "pointer"
              }}
            >
              Add slides (JPG/PNG) — up to {MAX_SLIDES}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png"
              multiple
              style={{ display: "none" }}
              onChange={e => addFiles(e.target.files)}
            />
          </div>

          <div style={{ padding: "0 16px 16px" }}>
            {slides.map((s, idx) => (
              <div
                key={s.id}
                onClick={() => {
                  setActiveId(s.id);
                  setHoveredCell(null);
                  setHoverPos(null);
                }}
                style={{
                  display: "flex",
                  gap: 10,
                  alignItems: "center",
                  padding: 10,
                  borderRadius: 8,
                  border: `1px solid ${s.id === activeId ? COLORS.accent : COLORS.border}`,
                  marginBottom: 8,
                  cursor: "pointer"
                }}
              >
                <img src={s.dataUrl} style={{ width: 46, height: 36, objectFit: "cover", borderRadius: 6 }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12, color: s.id === activeId ? COLORS.accent : COLORS.text }}>
                    Slide {idx + 1}
                  </div>
                  <div style={{ fontSize: 10, color: COLORS.textMuted }}>
                    {s.loading ? "Analyzing..." : s.analyzed ? `${slideStats(s).pct.toFixed(1)}%` : "Not analyzed"}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {activeSlide && (
            <div style={{ padding: 16, borderTop: `1px solid ${COLORS.border}` }}>
              <button
                onClick={() => analyzeSlide(activeSlide.id)}
                disabled={activeSlide.loading}
                style={{
                  width: "100%",
                  padding: 10,
                  borderRadius: 8,
                  border: "none",
                  cursor: activeSlide.loading ? "not-allowed" : "pointer",
                  background: activeSlide.loading
                    ? COLORS.border
                    : `linear-gradient(135deg, ${COLORS.accent}, ${COLORS.accentDim})`,
                  color: activeSlide.loading ? COLORS.textMuted : COLORS.bg,
                  fontWeight: 800,
                  letterSpacing: 2
                }}
              >
                {activeSlide.loading ? (
                <span style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                    <span style={{
                    display: "inline-block",
                    width: 14,
                    height: 14,
                    border: "2px solid currentColor",
                    borderTopColor: "transparent",
                    borderRadius: "50%",
                    animation: "spin 0.7s linear infinite"
                    }} />
                    ANALYZING...
                </span>
                ) : activeSlide.analyzed ? "RE-ANALYZE" : "ANALYZE SLIDE"}
              </button>
                {slides.length > 1 && (
                <button
                    onClick={async () => {
                        const toAnalyze = slides.filter(s => !s.loading).map(s => s.id);
                        for (const id of toAnalyze) {
                        setActiveId(id);
                        // Wait for React to re-render the img tag with the new slide
                        await new Promise(r => setTimeout(r, 200));
                        // Manually set loading state since we're bypassing the normal check
                        updateSlide(id, { loading: true, analyzed: false, cells: [] });
                        await new Promise(r => setTimeout(r, 50));
                        await analyzeSlide(id, true);
                        }
                    }}
                    disabled={slides.some(s => s.loading)}
                    style={{
                    width: "100%",
                    marginTop: 8,
                    padding: 8,
                    borderRadius: 8,
                    border: `1px solid ${COLORS.border}`,
                    background: "transparent",
                    color: slides.some(s => s.loading) ? COLORS.textMuted : COLORS.text,
                    cursor: slides.some(s => s.loading) ? "not-allowed" : "pointer",
                    fontSize: 11,
                    letterSpacing: 1
                    }}
                >
                {slides.some(s => s.loading) ? (
                <span style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                    <span style={{
                    display: "inline-block",
                    width: 12,
                    height: 12,
                    border: "2px solid currentColor",
                    borderTopColor: "transparent",
                    borderRadius: "50%",
                    animation: "spin 0.7s linear infinite"
                    }} />
                    ANALYZING...
                </span>
                ) : "ANALYZE ALL SLIDES"}
                </button>
                )}

              {activeSlide.analyzed && (
                <>
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    {(["view", "add", "remove"] as const).map(m => (
                    <button
                        key={m}
                        onClick={() => setMode(m)}
                        title={
                            m === "view" ? "View mode — hover cells to inspect" :
                            m === "add" ? "Add mode — click image to add a cell manually" :
                            "Exclude mode — click a cell to toggle it out of the count"
                        }
                        style={{
                          flex: 1,
                          padding: 8,
                          borderRadius: 8,
                          border: `1px solid ${mode === m ? COLORS.accent : COLORS.border}`,
                          background: mode === m ? `${COLORS.accent}20` : "transparent",
                          color: COLORS.text,
                          cursor: "pointer"
                        }}
                    >
                        {m === "view" ? "👁" : m === "add" ? "➕" : "🚫"}
                      </button>
                    ))}
                  </div>
                  {mode === "add" && (
                    <div style={{ marginTop: 10 }}>
                        <div style={{ fontSize: 10, color: COLORS.textMuted, letterSpacing: 2, marginBottom: 6 }}>
                        ADD TYPE
                        </div>

                        <div style={{ display: "flex", gap: 8 }}>
                        <button
                            onClick={() => setAddType("reticulocyte")}
                            style={{
                            flex: 1,
                            padding: 8,
                            borderRadius: 8,
                            border: `1px solid ${addType === "reticulocyte" ? COLORS.reticulocyte : COLORS.border}`,
                            background: addType === "reticulocyte" ? `${COLORS.reticulocyte}22` : "transparent",
                            color: COLORS.text,
                            cursor: "pointer",
                            fontWeight: 700
                            }}
                        >
                            ✕ Retic
                        </button>

                        <button
                            onClick={() => setAddType("rbc")}
                            style={{
                            flex: 1,
                            padding: 8,
                            borderRadius: 8,
                            border: `1px solid ${addType === "rbc" ? COLORS.rbc : COLORS.border}`,
                            background: addType === "rbc" ? `${COLORS.rbc}22` : "transparent",
                            color: COLORS.text,
                            cursor: "pointer",
                            fontWeight: 700
                            }}
                        >
                            ● RBC
                        </button>
                        </div>
                    </div>
                    )}
                  <div style={{ marginTop: 12 }}>
                    <div style={{ fontSize: 10, color: COLORS.textMuted, letterSpacing: 2, marginBottom: 6 }}>
                      MANUAL RBC COUNT
                    </div>
                    <input
                      type="number"
                      min={1}
                      value={activeSlide.manualRbcCount}
                      onChange={e => updateSlide(activeSlide.id, { manualRbcCount: e.target.value })}
                      placeholder="(optional)"
                      style={{
                        width: "100%",
                        padding: 9,
                        borderRadius: 8,
                        border: `1px solid ${activeSlide.manualRbcCount ? COLORS.accent : COLORS.border}`,
                        background: COLORS.card,
                        color: COLORS.text,
                        outline: "none"
                      }}
                    />
                  </div>
                </>
              )}
                            {/* OpenCV tuning */}
                            <div style={{ marginTop: 14 }}>
                <div style={{ fontSize: 10, color: COLORS.textMuted, letterSpacing: 2, marginBottom: 8 }}>
                  OPENCV TUNING
                </div>

                <div style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div style={{ fontSize: 11, color: COLORS.textMuted }}>
                        Min radius: <b style={{ color: COLORS.text }}>{cvMinRadius}px</b>
                    </div>

                    <RadiusPreview r={cvMinRadius} />
                    </div>
                  <input
                    type="range"
                    min={6}
                    max={30}
                    step={1}
                    value={cvMinRadius}
                    onChange={e => setCvMinRadius(parseInt(e.target.value, 10))}
                    style={{ width: "100%" }}
                  />
                </div>

                <div style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div style={{ fontSize: 11, color: COLORS.textMuted }}>
                        Max radius: <b style={{ color: COLORS.text }}>{cvMaxRadius}px</b>
                    </div>

                    <RadiusPreview r={cvMaxRadius} />
                    </div>
                  <input
                    type="range"
                    min={30}
                    max={140}
                    step={1}
                    value={cvMaxRadius}
                    onChange={e => setCvMaxRadius(parseInt(e.target.value, 10))}
                    style={{ width: "100%" }}
                  />
                </div>

                <div style={{ marginBottom: 10 }}>
                  <div style={{ fontSize: 10, color: COLORS.textMuted, marginBottom: 4 }}>
                    Speckle coverage: {(cvBlueThreshold * 100).toFixed(2)}% of cell area
                  </div>
                  <input
                    type="range"
                    min={0.001} max={0.05} step={0.001}
                    value={cvBlueThreshold}
                    onChange={e => setCvBlueThreshold(parseFloat(e.target.value))}
                    style={{ width: "100%" }}
                  />
                </div>
                <div style={{ marginBottom: 10 }}>
                    <div style={{ fontSize: 10, color: COLORS.textMuted, marginBottom: 4 }}>
                        Speckle strictness (K): <b style={{ color: COLORS.text }}>{cvSpeckleK.toFixed(1)}</b>
                    </div>
                    <input
                        type="range" min={1.5} max={5.0} step={0.1}
                        value={cvSpeckleK}
                        onChange={e => setCvSpeckleK(parseFloat(e.target.value))}
                        style={{ width: "100%" }}
                    />
                    </div>

                    <div style={{ marginBottom: 10 }}>
                    <div style={{ fontSize: 10, color: COLORS.textMuted, marginBottom: 4 }}>
                        Texture threshold (lapVar): <b style={{ color: COLORS.text }}>{cvLapVarMin}</b>
                    </div>
                    <input
                        type="range" min={5} max={80} step={1}
                        value={cvLapVarMin}
                        onChange={e => setCvLapVarMin(parseInt(e.target.value))}
                        style={{ width: "100%" }}
                    />
                    </div>
              </div>
            </div>
          )}
        </aside>

        {/* Center: image + overlay */}
        <main style={{ flex: 1, padding: 20 }}>
          {!activeSlide ? (
            <div style={{ color: COLORS.textMuted }}>Upload slides to begin.</div>
          ) : (
            <div style={{ position: "relative", display: "inline-block", lineHeight: 0 }}>
              <img
                ref={imgRef}
                src={activeSlide.dataUrl}
                alt="Blood smear"
                style={{ maxWidth: "100%", maxHeight: "75vh", borderRadius: 10, border: `1px solid ${COLORS.border}` }}
              />

              {activeSlide.analyzed && (
                <div
                  onClick={handleOverlayClick}
                  style={{ position: "absolute", inset: 0, cursor: mode === "add" ? "crosshair" : "default" }}
                >
                  {activeSlide.cells.map(cell => (
                    <div
                      key={cell.id}
                      onMouseEnter={e => {
                        setHoveredCell(cell.id);
                        setHoverPos({ x: e.clientX, y: e.clientY });
                      }}
                      onMouseMove={e => {
                        if (hoveredCell === cell.id) setHoverPos({ x: e.clientX, y: e.clientY });
                      }}
                      onMouseLeave={() => {
                        setHoveredCell(null);
                        setHoverPos(null);
                      }}
                      onClick={e => {
                        e.stopPropagation();
                        if (mode === "remove") toggleCell(cell.id);
                      }}
                      style={{
                        position: "absolute",
                        left: `${cell.x}%`,
                        top: `${cell.y}%`,
                        width: 32,
                        height: 32,
                        marginLeft: -16,
                        marginTop: -16,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        zIndex: hoveredCell === cell.id ? 10 : 1,
                        cursor: mode === "remove" ? "pointer" : "default"
                      }}
                    >
                      {cell.type === "reticulocyte" ? (
                        <svg
                          width={18}
                          height={18}
                          viewBox="0 0 20 20"
                          style={{
                            transform: hoveredCell === cell.id ? "scale(1.6)" : "scale(1)",
                            transition: "transform 0.1s ease",
                            filter: hoveredCell === cell.id ? `drop-shadow(0 0 4px ${COLORS.reticulocyte})` : "none"
                          }}
                        >
                          <line
                            x1="3"
                            y1="3"
                            x2="17"
                            y2="17"
                            stroke={cell.removed ? `${COLORS.textMuted}88` : COLORS.reticulocyte}
                            strokeWidth={cell.removed ? 1.5 : 2.5}
                            strokeLinecap="round"
                          />
                          <line
                            x1="17"
                            y1="3"
                            x2="3"
                            y2="17"
                            stroke={cell.removed ? `${COLORS.textMuted}88` : COLORS.reticulocyte}
                            strokeWidth={cell.removed ? 1.5 : 2.5}
                            strokeLinecap="round"
                          />
                        </svg>
                      ) : (
                        <svg
                            width={20}
                            height={20}
                            viewBox="0 0 20 20"
                            style={{
                            transform: hoveredCell === cell.id ? "scale(1.45)" : "scale(1)",
                            transition: "transform 0.1s ease",
                            filter: hoveredCell === cell.id
                                ? "drop-shadow(0 0 4px rgba(0,0,0,0.5))"
                                : "none"
                            }}
                        >
                            {/* black filled center */}
                            <circle
                            cx="10"
                            cy="10"
                            r="4.2"
                            fill={cell.removed ? `${COLORS.textMuted}66` : "rgba(0,0,0,0.85)"}
                            opacity={cell.removed ? 0.25 : 0.85}
                            />
                        
                            {/* white outer ring */}
                            <circle
                            cx="10"
                            cy="10"
                            r="5.6"
                            fill="none"
                            stroke={cell.removed ? `${COLORS.textMuted}66` : "rgba(255,255,255,0.95)"}
                            strokeWidth="1.6"
                            opacity={cell.removed ? 0.25 : 1}
                            />
                        </svg>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Hover tooltip */}
              {hoveredCellData && hoverPos && (
                <div
                  style={{
                    position: "fixed",
                    left: hoverPos.x + 12,
                    top: hoverPos.y + 12,
                    zIndex: 9999,
                    pointerEvents: "none",
                    background: COLORS.card,
                    border: `1px solid ${
                      hoveredCellData.type === "reticulocyte" ? COLORS.reticulocyte : COLORS.rbc
                    }`,
                    borderRadius: 10,
                    padding: "10px 12px",
                    minWidth: 190,
                    boxShadow: "0 10px 30px rgba(0,0,0,0.35)"
                  }}
                >
                  <div style={{ fontWeight: 800, fontSize: 12, color: COLORS.text, marginBottom: 6 }}>
                    {formatCellLabel(hoveredCellData)}
                  </div>

                  <div style={{ fontSize: 11, color: COLORS.textMuted, lineHeight: 1.5 }}>
                    <div>
                      <span style={{ opacity: 0.8 }}>Confidence:</span>{" "}
                      <span style={{ color: COLORS.text }}>
                        {Math.round(((hoveredCellData.confidence ?? 1) * 100))}%
                      </span>
                    </div>

                    <div>
                      <span style={{ opacity: 0.8 }}>Position:</span>{" "}
                      <span style={{ color: COLORS.text }}>
                        {hoveredCellData.x.toFixed(1)}%, {hoveredCellData.y.toFixed(1)}%
                      </span>
                    </div>

                    {extractBlueFrac(hoveredCellData.notes) !== null && (
                      <div>
                        <span style={{ opacity: 0.8 }}>Blue frac:</span>{" "}
                        <span style={{ color: COLORS.text }}>
                          {(extractBlueFrac(hoveredCellData.notes)! * 100).toFixed(2)}%
                        </span>
                      </div>
                    )}

                    {hoveredCellData.notes && (
                      <div style={{ marginTop: 6, fontSize: 10, opacity: 0.9 }}>
                        {hoveredCellData.notes}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {error && (
        <div
          style={{
            position: "fixed",
            right: 16,
            bottom: 16,
            padding: 12,
            borderRadius: 10,
            border: `1px solid ${COLORS.error}`,
            background: COLORS.card,
            color: COLORS.error,
            maxWidth: 520
          }}
        >
          {error}
          <div style={{ color: COLORS.textMuted, fontSize: 11, marginTop: 6 }}>
            Tips: if circles are missing, raise Max radius; if too many false retics, raise Blue threshold.
          </div>
        </div>
      )}
    </div>
    </>
  );
}
