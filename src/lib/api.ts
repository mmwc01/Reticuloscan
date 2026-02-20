export async function analyzeSlideViaApi(args: {
    dataUrl: string;
    mediaType: string;
  }){
    const resp = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
  
    const raw = await resp.text(); // <- never .json() directly
  
    let data: any = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      // keep data null; we'll surface raw
    }
  
    if (!resp.ok) {
      const msg =
        data?.error?.message ||
        (raw ? `Server returned non-JSON: ${raw.slice(0, 200)}` : `Server returned empty response (${resp.status})`);
      throw new Error(msg);
    }
  
    if (!data) {
      throw new Error("Server returned empty/non-JSON success response.");
    }
  
    return data;
  }
  