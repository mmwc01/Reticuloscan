export type CellType = "reticulocyte" | "rbc";

export type Cell = {
  id: number;
  type: CellType;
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
  manualRbcCount: string;
};
