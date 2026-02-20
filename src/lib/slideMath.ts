export type Cell = {
    id: number;
    type: "reticulocyte" | "rbc";
    x: number;
    y: number;
    confidence?: number;
    notes?: string;
    removed?: boolean;
  };
  
  export type Slide = {
    id: number;
    dataUrl: string;
    mimeType: string;
    fileName: string;
    cells: Cell[];
    analyzed: boolean;
    loading: boolean;
    manualRbcCount: string; // "" means not set
  };
  
  export function slideStats(slide: Slide) {
    const visible = slide.cells.filter(c => !c.removed);
    const reticCount = visible.filter(c => c.type === "reticulocyte").length;
    const rbcCount = visible.filter(c => c.type === "rbc").length;
  
    const manual = slide.manualRbcCount !== "" ? parseInt(slide.manualRbcCount, 10) : null;
    const totalForPct = manual && manual > 0 ? manual : visible.length;
    const pct = totalForPct > 0 ? (reticCount / totalForPct) * 100 : 0;
  
    return { reticCount, rbcCount, totalForPct, pct, usingManual: !!(manual && manual > 0) };
  }
  