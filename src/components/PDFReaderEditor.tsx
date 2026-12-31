import React, { useState, useEffect, useRef, useCallback } from 'react';
import type { EditorTool, Annotation, StrokeAnnotation, TextAnnotation, ShapeAnnotation, StampAnnotation, AnnotationPoint } from '../types';
import { loadPDFDocument, renderPageToCanvas, exportAnnotatedPDF, generatePageThumbnail } from '../utils/pdfModifier';
import { detectFileCategory, mergeAndConvertFiles } from '../utils/fileConverter';
import type * as pdfjsLib from 'pdfjs-dist';
import { 
  Highlighter, 
  PenTool, 
  Type, 
  Square, 
  Circle, 
  ShieldBan, 
  Stamp, 
  FileSignature, 
  Undo2, 
  Trash2, 
  ChevronLeft, 
  ChevronRight, 
  ZoomIn, 
  ZoomOut, 
  RotateCw, 
  Download, 
  Printer, 
  UploadCloud, 
  Loader2, 
  MousePointer, 
  FileText,
  Maximize2,
  CheckCircle2
} from 'lucide-react';
import confetti from 'canvas-confetti';

interface PDFReaderEditorProps {
  initialFile?: File | null;
  initialFileName?: string;
  onClearInitialFile?: () => void;
}

export const PDFReaderEditor: React.FC<PDFReaderEditorProps> = ({
  initialFile,
  initialFileName,
  onClearInitialFile,
}) => {
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pdfBuffer, setPdfBuffer] = useState<ArrayBuffer | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [scale, setScale] = useState<number>(1.25);
  const [rotation, setRotation] = useState<number>(0);
  const [thumbnails, setThumbnails] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Editor Tools & State
  const [currentTool, setCurrentTool] = useState<EditorTool>('select');
  const [color, setColor] = useState<string>('#fde047'); // Default fluorescent yellow for highlighter
  const [strokeWidth, setStrokeWidth] = useState<number>(16);
  const [fontSize, setFontSize] = useState<number>(16);
  const [isBold, setIsBold] = useState<boolean>(false);
  const [annotations, setAnnotations] = useState<Record<number, Annotation[]>>({});
  
  // Signature modal state
  const [isSignatureModalOpen, setIsSignatureModalOpen] = useState(false);
  const [signatureDataUrl, setSignatureDataUrl] = useState<string | null>(null);

  // Canvas & interactive refs
  const pdfCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const sigCanvasRef = useRef<HTMLCanvasElement>(null);

  // Drawing state
  const isDrawingRef = useRef<boolean>(false);
  const currentPointsRef = useRef<AnnotationPoint[]>([]);
  const startPointRef = useRef<AnnotationPoint | null>(null);

  // Text input overlay state
  const [activeTextInput, setActiveTextInput] = useState<{ x: number; y: number; text: string } | null>(null);

  // Quick stamps list & selected stamp
  const QUICK_STAMPS = [
    { text: 'APPROVATO', color: '#16a34a' },
    { text: 'CONFIDENZIALE', color: '#dc2626' },
    { text: 'BOZZA', color: '#d97706' },
    { text: 'PAGATO', color: '#2563eb' },
    { text: 'URGENTE', color: '#e11d48' },
  ];
  const [selectedStamp, setSelectedStamp] = useState(QUICK_STAMPS[0]);
  const signatureImageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());

  // Load PDF file into reader (with on-the-fly conversion if user loads a Word, Excel, Image or text file)
  const loadPdf = useCallback(async (fileOrBuffer: File | ArrayBuffer, name: string) => {
    try {
      setIsLoading(true);
      let targetName = name;

      let buffer: ArrayBuffer;
      if (fileOrBuffer instanceof File) {
        const ext = fileOrBuffer.name.split('.').pop()?.toLowerCase() || '';
        if (ext === 'doc' || ext === 'ppt') {
          throw new Error(
            `Formato legacy .${ext.toUpperCase()} non supportato. Salva il file come .${
              ext === 'doc' ? 'DOCX' : 'PPTX'
            } e riprova.`
          );
        }
        const isPdf = ext === 'pdf' || fileOrBuffer.type.includes('pdf');

        if (!isPdf) {
          // Automatic on-the-fly conversion of Word, Excel, Text, or Image to digitized A4 PDF
          const cat = detectFileCategory(fileOrBuffer);
          const res = await mergeAndConvertFiles(
            [
              {
                id: `reader-auto-${Date.now()}`,
                file: fileOrBuffer,
                name: fileOrBuffer.name,
                size: fileOrBuffer.size,
                type: fileOrBuffer.type,
                extension: ext.toUpperCase(),
                category: cat,
                status: 'ready',
              },
            ],
            {
              outputFileName: `${fileOrBuffer.name.replace(/\.[^/.]+$/, '')}.pdf`,
              quality: {
                preset: 'print-300',
                dpi: 300,
                jpegQuality: 0.95,
                colorSpace: 'rgb',
                optimizeImages: true,
              },
              security: { enabled: false, allowPrinting: true, allowCopying: true, allowModifying: false },
              watermark: { enabled: false, text: '', opacity: 0.2, fontSize: 40, rotation: 45, color: '#000', layout: 'center' },
              pageNumber: { enabled: true, format: 'page_of_total', position: 'bottom-center', fontSize: 9 },
              pageSize: 'a4',
              pageOrientation: 'auto',
              margins: 'standard',
              stripMetadata: true,
            }
          );
          buffer = res.pdfBytes.buffer as ArrayBuffer;
          targetName = `${fileOrBuffer.name.replace(/\.[^/.]+$/, '')}.pdf`;
        } else {
          buffer = await fileOrBuffer.arrayBuffer();
        }
      } else {
        buffer = fileOrBuffer;
      }

      setFileName(targetName);
      setPdfBuffer(buffer);

      const doc = await loadPDFDocument(buffer);
      setPdfDoc(doc);
      setTotalPages(doc.numPages);
      setCurrentPage(1);
      setAnnotations({});

      // Generate thumbnails for sidebar
      const thumbs: string[] = [];
      for (let i = 1; i <= Math.min(doc.numPages, 30); i++) {
        const thumb = await generatePageThumbnail(doc, i, 120);
        thumbs.push(thumb);
      }
      setThumbnails(thumbs);
    } catch (err: any) {
      console.error('Errore nel caricamento del file PDF:', err);
      setErrorMessage(`Impossibile aprire il file: ${err.message || err}`);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Check initialFile from props
  useEffect(() => {
    if (initialFile) {
      loadPdf(initialFile, initialFileName || initialFile.name);
      onClearInitialFile?.();
    }
  }, [initialFile, initialFileName, loadPdf, onClearInitialFile]);

  // Render current page when page, scale, or rotation changes
  useEffect(() => {
    if (!pdfDoc || !pdfCanvasRef.current || !overlayCanvasRef.current) return;

    let isCancelled = false;

    const renderCurrent = async () => {
      try {
        const dims = await renderPageToCanvas(
          pdfDoc,
          currentPage,
          pdfCanvasRef.current!,
          scale,
          rotation
        );

        if (isCancelled) return;

        // Sync overlay canvas dimensions with PDF canvas
        if (overlayCanvasRef.current) {
          overlayCanvasRef.current.width = dims.width;
          overlayCanvasRef.current.height = dims.height;
          redrawOverlay();
        }
      } catch (err) {
        console.error('Errore nel rendering della pagina:', err);
      }
    };

    renderCurrent();

    return () => {
      isCancelled = true;
    };
  }, [pdfDoc, currentPage, scale, rotation]);

  // Redraw all annotations on the overlay canvas
  const redrawOverlay = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Apply view rotation transform so annotations stay aligned at 0/90/180/270 deg
    ctx.save();
    if (rotation === 90) {
      ctx.translate(canvas.width, 0);
      ctx.rotate(Math.PI / 2);
    } else if (rotation === 180) {
      ctx.translate(canvas.width, canvas.height);
      ctx.rotate(Math.PI);
    } else if (rotation === 270) {
      ctx.translate(0, canvas.height);
      ctx.rotate((3 * Math.PI) / 2);
    }

    const pageAnnotations = annotations[currentPage] || [];

    for (const ann of pageAnnotations) {
      ctx.save();

      if (ann.type === 'highlight') {
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = ann.strokeWidth * scale;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = ann.opacity || 0.4;
        ctx.beginPath();
        if (ann.points.length > 0) {
          ctx.moveTo(ann.points[0].x * scale, ann.points[0].y * scale);
          for (let i = 1; i < ann.points.length; i++) {
            ctx.lineTo(ann.points[i].x * scale, ann.points[i].y * scale);
          }
        }
        ctx.stroke();
      } else if (ann.type === 'pen') {
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = ann.strokeWidth * scale;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = ann.opacity || 1.0;
        ctx.beginPath();
        if (ann.points.length > 0) {
          ctx.moveTo(ann.points[0].x * scale, ann.points[0].y * scale);
          for (let i = 1; i < ann.points.length; i++) {
            ctx.lineTo(ann.points[i].x * scale, ann.points[i].y * scale);
          }
        }
        ctx.stroke();
      } else if (ann.type === 'text') {
        ctx.fillStyle = ann.color;
        ctx.font = `${ann.isBold ? 'bold ' : ''}${ann.fontSize * scale}px system-ui, -apple-system, sans-serif`;
        ctx.fillText(ann.text, ann.x * scale, ann.y * scale);
      } else if (ann.type === 'rectangle') {
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = ann.strokeWidth * scale;
        if (ann.fillColor) {
          ctx.fillStyle = ann.fillColor;
          ctx.fillRect(ann.x * scale, ann.y * scale, ann.width * scale, ann.height * scale);
        }
        ctx.strokeRect(ann.x * scale, ann.y * scale, ann.width * scale, ann.height * scale);
      } else if (ann.type === 'redact') {
        // Pure solid black box for redaction
        ctx.fillStyle = '#000000';
        ctx.fillRect(ann.x * scale, ann.y * scale, ann.width * scale, ann.height * scale);
      } else if (ann.type === 'circle') {
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = ann.strokeWidth * scale;
        ctx.beginPath();
        const rx = (ann.width * scale) / 2;
        const ry = (ann.height * scale) / 2;
        ctx.ellipse(
          ann.x * scale + rx,
          ann.y * scale + ry,
          Math.abs(rx),
          Math.abs(ry),
          0,
          0,
          2 * Math.PI
        );
        if (ann.fillColor) {
          ctx.fillStyle = ann.fillColor;
          ctx.fill();
        }
        ctx.stroke();
      } else if (ann.type === 'stamp' || ann.type === 'signature') {
        if (ann.dataUrl) {
          let img = signatureImageCacheRef.current.get(ann.dataUrl);
          if (!img) {
            img = new Image();
            img.onload = () => redrawOverlay();
            img.src = ann.dataUrl;
            signatureImageCacheRef.current.set(ann.dataUrl, img);
          }
          if (img.complete && img.naturalWidth > 0) {
            ctx.drawImage(img, ann.x * scale, ann.y * scale, ann.width * scale, ann.height * scale);
          }
        } else if (ann.text) {
          // Visual badge
          const w = (ann.width || 140) * scale;
          const h = (ann.height || 36) * scale;
          ctx.fillStyle = '#fef2f2';
          ctx.fillRect(ann.x * scale, ann.y * scale, w, h);
          ctx.strokeStyle = ann.color;
          ctx.lineWidth = 2 * scale;
          ctx.strokeRect(ann.x * scale, ann.y * scale, w, h);

          ctx.fillStyle = ann.color;
          ctx.font = `bold ${14 * scale}px system-ui, sans-serif`;
          ctx.fillText(ann.text, (ann.x + 8) * scale, (ann.y + 22) * scale);
        }
      }

      ctx.restore();
    }
    ctx.restore();
  }, [annotations, currentPage, scale, rotation]);

  useEffect(() => {
    redrawOverlay();
  }, [redrawOverlay]);

  // Pointer coordinate calculation relative to canvas in unscaled, unrotated PDF points
  const getCanvasCoords = (e: React.MouseEvent<HTMLCanvasElement>): AnnotationPoint => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const clickX = ((e.clientX - rect.left) * (canvas.width / rect.width)) / scale;
    const clickY = ((e.clientY - rect.top) * (canvas.height / rect.height)) / scale;
    const cw = canvas.width / scale;
    const ch = canvas.height / scale;

    if (rotation === 90) {
      return { x: clickY, y: cw - clickX };
    } else if (rotation === 180) {
      return { x: cw - clickX, y: ch - clickY };
    } else if (rotation === 270) {
      return { x: ch - clickY, y: clickX };
    }
    return { x: clickX, y: clickY };
  };

  // Drawing event handlers
  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (currentTool === 'select') return;

    const pt = getCanvasCoords(e);

    if (currentTool === 'text') {
      setActiveTextInput({ x: pt.x, y: pt.y, text: '' });
      return;
    }

    if (currentTool === 'stamp') {
      const newAnn: StampAnnotation = {
        id: `stamp-${Date.now()}`,
        type: 'stamp',
        pageNumber: currentPage,
        x: pt.x,
        y: pt.y,
        width: 140,
        height: 36,
        text: selectedStamp.text,
        color: selectedStamp.color,
        opacity: 0.9,
        timestamp: Date.now(),
      };
      addAnnotation(newAnn);
      return;
    }

    if (currentTool === 'signature' && signatureDataUrl) {
      const newAnn: StampAnnotation = {
        id: `sig-${Date.now()}`,
        type: 'signature',
        pageNumber: currentPage,
        x: pt.x,
        y: pt.y,
        width: 150,
        height: 60,
        dataUrl: signatureDataUrl,
        color: '#000000',
        opacity: 1.0,
        timestamp: Date.now(),
      };
      addAnnotation(newAnn);
      return;
    }

    isDrawingRef.current = true;
    startPointRef.current = pt;
    currentPointsRef.current = [pt];
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !startPointRef.current) return;
    const pt = getCanvasCoords(e);
    currentPointsRef.current.push(pt);

    // Live preview on overlay canvas
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    redrawOverlay();

    ctx.save();
    if (rotation === 90) {
      ctx.translate(canvas.width, 0);
      ctx.rotate(Math.PI / 2);
    } else if (rotation === 180) {
      ctx.translate(canvas.width, canvas.height);
      ctx.rotate(Math.PI);
    } else if (rotation === 270) {
      ctx.translate(0, canvas.height);
      ctx.rotate((3 * Math.PI) / 2);
    }
    if (currentTool === 'highlight') {
      ctx.strokeStyle = color;
      ctx.lineWidth = strokeWidth * scale;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.moveTo(currentPointsRef.current[0].x * scale, currentPointsRef.current[0].y * scale);
      for (let i = 1; i < currentPointsRef.current.length; i++) {
        ctx.lineTo(currentPointsRef.current[i].x * scale, currentPointsRef.current[i].y * scale);
      }
      ctx.stroke();
    } else if (currentTool === 'pen') {
      ctx.strokeStyle = color;
      ctx.lineWidth = strokeWidth * scale;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(currentPointsRef.current[0].x * scale, currentPointsRef.current[0].y * scale);
      for (let i = 1; i < currentPointsRef.current.length; i++) {
        ctx.lineTo(currentPointsRef.current[i].x * scale, currentPointsRef.current[i].y * scale);
      }
      ctx.stroke();
    } else if (currentTool === 'rectangle' || currentTool === 'redact') {
      const sp = startPointRef.current;
      const w = (pt.x - sp.x) * scale;
      const h = (pt.y - sp.y) * scale;
      if (currentTool === 'redact') {
        ctx.fillStyle = '#000000';
        ctx.fillRect(sp.x * scale, sp.y * scale, w, h);
      } else {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2 * scale;
        ctx.strokeRect(sp.x * scale, sp.y * scale, w, h);
      }
    } else if (currentTool === 'circle') {
      const sp = startPointRef.current;
      const rx = ((pt.x - sp.x) * scale) / 2;
      const ry = ((pt.y - sp.y) * scale) / 2;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2 * scale;
      ctx.beginPath();
      ctx.ellipse(sp.x * scale + rx, sp.y * scale + ry, Math.abs(rx), Math.abs(ry), 0, 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.restore();
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !startPointRef.current) return;
    const pt = getCanvasCoords(e);
    const sp = startPointRef.current;

    isDrawingRef.current = false;

    if (currentTool === 'highlight') {
      const newAnn: StrokeAnnotation = {
        id: `hl-${Date.now()}`,
        type: 'highlight',
        pageNumber: currentPage,
        points: [...currentPointsRef.current],
        strokeWidth: strokeWidth,
        color: color,
        opacity: 0.45,
        timestamp: Date.now(),
      };
      addAnnotation(newAnn);
    } else if (currentTool === 'pen') {
      const newAnn: StrokeAnnotation = {
        id: `pen-${Date.now()}`,
        type: 'pen',
        pageNumber: currentPage,
        points: [...currentPointsRef.current],
        strokeWidth: strokeWidth,
        color: color,
        opacity: 1.0,
        timestamp: Date.now(),
      };
      addAnnotation(newAnn);
    } else if (currentTool === 'rectangle' || currentTool === 'redact') {
      const x = Math.min(sp.x, pt.x);
      const y = Math.min(sp.y, pt.y);
      const w = Math.abs(pt.x - sp.x);
      const h = Math.abs(pt.y - sp.y);

      if (w > 5 && h > 5) {
        const newAnn: ShapeAnnotation = {
          id: `rect-${Date.now()}`,
          type: currentTool,
          pageNumber: currentPage,
          x,
          y,
          width: w,
          height: h,
          strokeWidth: 2,
          color: currentTool === 'redact' ? '#000000' : color,
          opacity: 1.0,
          timestamp: Date.now(),
        };
        addAnnotation(newAnn);
      }
    } else if (currentTool === 'circle') {
      const x = Math.min(sp.x, pt.x);
      const y = Math.min(sp.y, pt.y);
      const w = Math.abs(pt.x - sp.x);
      const h = Math.abs(pt.y - sp.y);

      if (w > 5 && h > 5) {
        const newAnn: ShapeAnnotation = {
          id: `circ-${Date.now()}`,
          type: 'circle',
          pageNumber: currentPage,
          x,
          y,
          width: w,
          height: h,
          strokeWidth: 2,
          color: color,
          opacity: 1.0,
          timestamp: Date.now(),
        };
        addAnnotation(newAnn);
      }
    }

    startPointRef.current = null;
    currentPointsRef.current = [];
  };

  const addAnnotation = (ann: Annotation) => {
    setAnnotations((prev) => {
      const pageList = prev[currentPage] || [];
      return {
        ...prev,
        [currentPage]: [...pageList, ann],
      };
    });
  };

  // Undo last annotation on current page
  const handleUndo = () => {
    setAnnotations((prev) => {
      const pageList = prev[currentPage] || [];
      if (pageList.length === 0) return prev;
      return {
        ...prev,
        [currentPage]: pageList.slice(0, -1),
      };
    });
  };

  // Clear all annotations on current page
  const handleClearPage = () => {
    if (confirm('Vuoi rimuovere tutte le annotazioni su questa pagina?')) {
      setAnnotations((prev) => ({
        ...prev,
        [currentPage]: [],
      }));
    }
  };

  // Confirm Text input
  const handleConfirmText = () => {
    if (!activeTextInput || !activeTextInput.text.trim()) {
      setActiveTextInput(null);
      return;
    }

    const newAnn: TextAnnotation = {
      id: `txt-${Date.now()}`,
      type: 'text',
      pageNumber: currentPage,
      x: activeTextInput.x,
      y: activeTextInput.y,
      text: activeTextInput.text,
      fontSize: fontSize,
      isBold: isBold,
      color: color,
      opacity: 1.0,
      timestamp: Date.now(),
    };

    addAnnotation(newAnn);
    setActiveTextInput(null);
  };

  // Tool change helper with nice defaults
  const selectTool = (tool: EditorTool) => {
    setCurrentTool(tool);
    if (tool === 'highlight') {
      setColor('#fde047'); // Yellow
      setStrokeWidth(18);
    } else if (tool === 'pen') {
      setColor('#e11d48'); // Red
      setStrokeWidth(3);
    } else if (tool === 'redact') {
      setColor('#000000');
    }
  };

  // Export modified PDF
  const handleExport = async () => {
    if (!pdfBuffer) return;

    try {
      setIsExporting(true);
      const exportedBytes = await exportAnnotatedPDF(pdfBuffer, annotations);
      const blob = new Blob([exportedBytes as any], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);

      const link = document.createElement('a');
      link.href = url;
      link.download = fileName.replace(/\.pdf$/i, '') + '_Modificato.pdf';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      try {
        confetti({
          particleCount: 70,
          spread: 60,
          origin: { y: 0.8 },
        });
      } catch {}
    } catch (err: any) {
      console.error('Errore durante il salvataggio del PDF modificato:', err);
      setErrorMessage(`Errore nel salvataggio del PDF: ${err.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  // Print PDF directly with annotations merged via hidden iframe
  const handlePrint = () => {
    if (!pdfCanvasRef.current) return;
    const baseCanvas = pdfCanvasRef.current;
    const composite = document.createElement('canvas');
    composite.width = baseCanvas.width;
    composite.height = baseCanvas.height;
    const cCtx = composite.getContext('2d');
    if (cCtx) {
      cCtx.drawImage(baseCanvas, 0, 0);
      if (overlayCanvasRef.current) {
        cCtx.drawImage(overlayCanvasRef.current, 0, 0);
      }
    }
    const dataUrl = composite.toDataURL('image/png');

    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = 'none';
    document.body.appendChild(printFrame);

    const doc = printFrame.contentWindow?.document;
    if (doc) {
      doc.open();
      doc.write(`
        <html>
          <head><title>Stampa AontasPDF - ${fileName}</title></head>
          <body style="margin:0;display:flex;align-items:center;justify-content:center;">
            <img src="${dataUrl}" style="max-width:100%;height:auto;" />
          </body>
        </html>
      `);
      doc.close();

      setTimeout(() => {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
        setTimeout(() => {
          document.body.removeChild(printFrame);
        }, 2000);
      }, 500);
    }
  };

  // Signature drawing pad logic
  const isSigDrawing = useRef(false);
  const handleSigMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    isSigDrawing.current = true;
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    ctx.beginPath();
    ctx.moveTo(e.clientX - rect.left, e.clientY - rect.top);
  };

  const handleSigMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isSigDrawing.current) return;
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    ctx.lineTo(e.clientX - rect.left, e.clientY - rect.top);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.stroke();
  };

  const handleSigMouseUp = () => {
    isSigDrawing.current = false;
  };

  const handleSaveSignature = () => {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL('image/png');
    setSignatureDataUrl(url);
    setIsSignatureModalOpen(false);
    setCurrentTool('signature');
  };

  const handleClearSignature = () => {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  return (
    <div className="flex-1 min-h-0 w-full flex flex-col overflow-hidden">
      {/* Intestazione immediata */}
      <header className="h-[52px] px-4 bg-[var(--bg-panel)] border-b border-[var(--border)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="text-[15px] font-bold text-[var(--text-primary)] whitespace-nowrap">
            Lettore &amp; Modificatore PDF
          </h1>
          <span className="text-xs text-[var(--text-secondary)] truncate" title={fileName}>
            {pdfDoc
              ? `${fileName} · Pagina ${currentPage} di ${totalPages}`
              : 'Lettura, evidenziazione, testo, forme, timbri, firma grafica e oscuramento'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {pdfDoc && (
            <>
              {/* Navigazione pagine */}
              <div className="flex items-center gap-1 px-1.5 h-8 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] text-xs">
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage <= 1}
                  className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono font-semibold text-[var(--text-primary)] px-1">
                  {currentPage}/{totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={currentPage >= totalPages}
                  className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Zoom & Rotazione */}
              <div className="flex items-center gap-1 px-1.5 h-8 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] text-xs">
                <button
                  type="button"
                  onClick={() => setScale((s) => Math.max(0.6, s - 0.15))}
                  title="Riduci zoom"
                  className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono text-[var(--text-primary)] w-11 text-center">
                  {Math.round(scale * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setScale((s) => Math.min(2.5, s + 0.15))}
                  title="Aumenta zoom"
                  className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  title="Ruota vista di 90°"
                  className="p-1 pl-1.5 ml-0.5 border-l border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>
              </div>

              <label className="h-8 px-2.5 text-xs ui-btn-secondary inline-flex items-center cursor-pointer">
                <span>Apri altro</span>
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      loadPdf(e.target.files[0], e.target.files[0].name);
                      e.target.value = '';
                    }
                  }}
                />
              </label>

              <button
                type="button"
                onClick={handlePrint}
                title="Stampa pagina corrente"
                className="w-8 h-8 ui-btn-secondary flex items-center justify-center cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={handleExport}
                disabled={isExporting}
                className="h-8 px-3 text-xs ui-btn-primary inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isExporting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Salvataggio...</span>
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5" />
                    <span>Salva PDF</span>
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </header>

      {/* Messaggio errore */}
      {errorMessage && (
        <div className="mx-4 mt-2.5 px-3.5 py-2 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent-text)] text-xs flex items-center justify-between gap-2 shrink-0">
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="font-bold px-1.5 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Stato vuoto */}
      {!pdfDoc && (
        <div className="flex-1 min-h-0 p-6 flex items-center justify-center">
          <div className="w-full max-w-lg rounded-[8px] bg-[var(--bg-panel)] border border-[var(--border)] p-8 text-center space-y-4">
            <div className="w-11 h-11 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] flex items-center justify-center mx-auto text-[var(--accent)]">
              <FileText className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">
                Apri un documento PDF dal computer
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Evidenzia, aggiungi note di testo, disegna a mano libera, inserisci timbri o firma grafica e oscura in modo permanente i dati riservati.
              </p>
            </div>
            <label className="h-9 px-4 text-xs ui-btn-primary inline-flex items-center gap-2 cursor-pointer">
              <UploadCloud className="w-4 h-4" />
              <span>Seleziona file PDF</span>
              <input
                type="file"
                accept=".pdf,application/pdf"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    loadPdf(e.target.files[0], e.target.files[0].name);
                    e.target.value = '';
                  }
                }}
              />
            </label>
          </div>
        </div>
      )}

      {/* Area Lettore & Strumenti */}
      {pdfDoc && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Barra strumenti di annotazione */}
          <div className="px-4 py-2 bg-[var(--bg-panel)] border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'select', label: 'Seleziona', icon: MousePointer },
                  { id: 'highlight', label: 'Evidenzia', icon: Highlighter },
                  { id: 'pen', label: 'Penna', icon: PenTool },
                  { id: 'text', label: 'Testo', icon: Type },
                  { id: 'rectangle', label: 'Rettangolo', icon: Square },
                  { id: 'circle', label: 'Cerchio', icon: Circle },
                  { id: 'redact', label: 'Oscura', icon: ShieldBan },
                  { id: 'stamp', label: 'Timbro', icon: Stamp },
                ] as { id: EditorTool; label: string; icon: React.ComponentType<{ className?: string }> }[]
              ).map(({ id, label, icon: Icon }) => {
                const active = currentTool === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => selectTool(id)}
                    className={`h-7 px-2.5 rounded-[6px] border inline-flex items-center gap-1.5 transition cursor-pointer ${
                      active
                        ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent-text)] font-semibold'
                        : 'bg-[var(--bg-surface)] border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setIsSignatureModalOpen(true)}
                className={`h-7 px-2.5 rounded-[6px] border inline-flex items-center gap-1.5 transition cursor-pointer ${
                  currentTool === 'signature'
                    ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent-text)] font-semibold'
                    : 'bg-[var(--bg-surface)] border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                }`}
              >
                <FileSignature className="w-3.5 h-3.5" />
                <span>Firma</span>
              </button>
            </div>

            {/* Opzioni timbro rapido */}
            {currentTool === 'stamp' && (
              <div className="flex items-center gap-1 pl-2 border-l border-[var(--border)] flex-wrap">
                {QUICK_STAMPS.map((st) => (
                  <button
                    key={st.text}
                    type="button"
                    onClick={() => setSelectedStamp(st)}
                    className={`h-6 px-2 rounded text-[10.5px] font-bold border cursor-pointer ${
                      selectedStamp.text === st.text
                        ? 'bg-[var(--bg-surface)] border-[var(--text-primary)]'
                        : 'bg-[var(--bg-panel)] border-[var(--border)] opacity-75 hover:opacity-100'
                    }`}
                    style={{ color: st.color }}
                  >
                    {st.text}
                  </button>
                ))}
              </div>
            )}

            {/* Colori inchiostro e spessore tratto */}
            {(currentTool === 'highlight' || currentTool === 'pen' || currentTool === 'text') && (
              <div className="flex items-center gap-2 pl-2 border-l border-[var(--border)]">
                {currentTool === 'highlight' ? (
                  <div className="flex items-center gap-1">
                    {['#fde047', '#86efac', '#f472b6', '#67e8f9', '#fb923c'].map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setColor(c)}
                        className={`w-4 h-4 rounded-full border cursor-pointer ${
                          color === c
                            ? 'scale-110 border-[var(--text-primary)]'
                            : 'border-[var(--border-strong)] opacity-75'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center gap-1">
                    {['#e11d48', '#2563eb', '#16a34a', '#000000', '#ffffff'].map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setColor(c)}
                        className={`w-4 h-4 rounded-full border cursor-pointer ${
                          color === c
                            ? 'scale-110 border-[var(--text-primary)]'
                            : 'border-[var(--border-strong)] opacity-75'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <span>Tratto</span>
                  <input
                    type="range"
                    min={currentTool === 'highlight' ? '10' : '1'}
                    max={currentTool === 'highlight' ? '36' : '12'}
                    value={strokeWidth}
                    onChange={(e) => setStrokeWidth(Number(e.target.value))}
                    className="w-16 accent-[var(--accent)]"
                  />
                </div>
              </div>
            )}

            {/* Annulla / Pulisci pagina */}
            <div className="flex items-center gap-1 ml-auto">
              <button
                type="button"
                onClick={handleUndo}
                title="Annulla ultima annotazione"
                className="w-7 h-7 ui-btn-secondary flex items-center justify-center cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleClearPage}
                title="Rimuovi annotazioni sulla pagina corrente"
                className="w-7 h-7 ui-btn-secondary hover:text-[var(--accent)] flex items-center justify-center cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Corpo visualizzatore: Miniature pagine + Tela PDF */}
          <div className="flex-1 min-h-0 flex overflow-hidden">
            <aside className="hidden lg:flex w-[148px] shrink-0 h-full bg-[var(--bg-panel)] border-r border-[var(--border)] flex-col min-h-0">
              <div className="px-3 py-2 border-b border-[var(--border)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] shrink-0">
                Pagine ({totalPages})
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2">
                {thumbnails.map((thumb, idx) => {
                  const pageNum = idx + 1;
                  const isCurrent = pageNum === currentPage;
                  return (
                    <button
                      key={pageNum}
                      type="button"
                      onClick={() => setCurrentPage(pageNum)}
                      className={`w-full p-1.5 rounded-[6px] border text-left transition cursor-pointer ${
                        isCurrent
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="aspect-[1/1.4] bg-white border border-[var(--border)] overflow-hidden flex items-center justify-center">
                        <img
                          src={thumb}
                          alt={`Pagina ${pageNum}`}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div
                        className={`text-[10.5px] text-center font-semibold mt-1 ${
                          isCurrent ? 'text-[var(--accent-text)]' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        Pag. {pageNum}
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>

            <div
              ref={containerRef}
              className="flex-1 min-w-0 h-full overflow-auto bg-[var(--doc-desk)] p-4 sm:p-6 flex items-start justify-center relative"
            >
              {isLoading ? (
                <div className="flex flex-col items-center justify-center space-y-2 py-20 text-[var(--text-secondary)]">
                  <Loader2 className="w-6 h-6 text-[var(--accent)] animate-spin" />
                  <span className="text-xs font-semibold">Caricamento pagina...</span>
                </div>
              ) : (
                <div className="relative border border-[var(--border-strong)] bg-white my-auto">
                  <canvas ref={pdfCanvasRef} className="block select-none" />
                  <canvas
                    ref={overlayCanvasRef}
                    onMouseDown={handleMouseDown}
                    onMouseMove={handleMouseMove}
                    onMouseUp={handleMouseUp}
                    className={`absolute inset-0 block ${
                      currentTool === 'select'
                        ? 'cursor-default'
                        : currentTool === 'text'
                        ? 'cursor-text'
                        : 'cursor-crosshair'
                    }`}
                  />

                  {activeTextInput && (
                    <div
                      className="absolute z-20 bg-[var(--bg-panel)] border border-[var(--border-strong)] rounded-[6px] p-2 text-xs space-y-2"
                      style={{
                        left: `${activeTextInput.x * scale}px`,
                        top: `${activeTextInput.y * scale}px`,
                      }}
                    >
                      <input
                        type="text"
                        autoFocus
                        placeholder="Digita il testo..."
                        value={activeTextInput.text}
                        onChange={(e) =>
                          setActiveTextInput((prev) =>
                            prev ? { ...prev, text: e.target.value } : null
                          )
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleConfirmText();
                          if (e.key === 'Escape') setActiveTextInput(null);
                        }}
                        className="px-2 py-1 text-xs ui-input w-48"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setIsBold(!isBold)}
                          className={`px-2 py-0.5 rounded font-bold text-xs cursor-pointer ${
                            isBold
                              ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                              : 'ui-btn-secondary'
                          }`}
                        >
                          B
                        </button>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setActiveTextInput(null)}
                            className="px-2 py-0.5 text-xs ui-btn-secondary cursor-pointer"
                          >
                            Annulla
                          </button>
                          <button
                            type="button"
                            onClick={handleConfirmText}
                            className="px-2.5 py-0.5 text-xs ui-btn-primary cursor-pointer"
                          >
                            Inserisci
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modale Firma Grafica */}
      {isSignatureModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--overlay-bg)' }}
        >
          <div className="w-full max-w-md rounded-[8px] bg-[var(--bg-panel)] border border-[var(--border-strong)] p-5 text-[var(--text-primary)] space-y-3.5">
            <div className="flex items-center justify-between pb-2.5 border-b border-[var(--border)]">
              <div className="flex items-center gap-2 font-bold text-sm">
                <FileSignature className="w-4 h-4 text-[var(--accent)]" />
                <span>Disegna Firma Grafica</span>
              </div>
              <button
                type="button"
                onClick={() => setIsSignatureModalOpen(false)}
                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-[var(--text-secondary)]">
              Traccia la firma nel riquadro bianco, poi clicca sulla pagina PDF per posizionarla.
            </p>

            <div className="border border-[var(--border-strong)] rounded-[6px] bg-white overflow-hidden">
              <canvas
                ref={sigCanvasRef}
                width={380}
                height={160}
                onMouseDown={handleSigMouseDown}
                onMouseMove={handleSigMouseMove}
                onMouseUp={handleSigMouseUp}
                className="block w-full cursor-crosshair"
              />
            </div>

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={handleClearSignature}
                className="text-xs font-semibold text-[var(--accent-text)] hover:underline cursor-pointer"
              >
                Cancella
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsSignatureModalOpen(false)}
                  className="h-8 px-3 text-xs ui-btn-secondary cursor-pointer"
                >
                  Chiudi
                </button>
                <button
                  type="button"
                  onClick={handleSaveSignature}
                  className="h-8 px-3.5 text-xs ui-btn-primary cursor-pointer"
                >
                  Applica Firma
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
