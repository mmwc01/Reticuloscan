declare global {
    interface Window {
      __opencvReady?: Promise<boolean>;
    }
  }
  
  export async function waitForOpenCV(): Promise<void> {
    if (typeof window === "undefined") return;
    // If already loaded, resolve immediately
    // @ts-ignore
    if (window.cv && window.cv.Mat) return;
  
    const p = window.__opencvReady;
    if (!p) throw new Error("OpenCV script not loaded. Check index.html");
    await p;
  }
  