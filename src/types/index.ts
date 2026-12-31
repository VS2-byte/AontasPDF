export type AppMode = 'merge-convert' | 'reader-editor' | 'scanner' | 'ai-preview' | 'tools' | 'desktop-package';

export type QualityPreset = 'print-300' | 'screen-150' | 'compressed-72' | 'custom';

export type ThemeMode =
  | 'dark'
  | 'light'
  | 'dark-fluent'
  | 'dark-oled'
  | 'dark-nordic'
  | 'dark-ruby'
  | 'light-modern';

export interface QualityConfig {
  preset: QualityPreset;
  dpi: number;
  jpegQuality: number; // 0.1 to 1.0
  colorSpace: 'rgb' | 'grayscale';
  optimizeImages: boolean;
}

export interface SecurityConfig {
  enabled: boolean;
  userPassword?: string;
  ownerPassword?: string;
  allowPrinting: boolean;
  allowCopying: boolean;
  allowModifying: boolean;
}

export interface WatermarkConfig {
  enabled: boolean;
  text: string;
  opacity: number; // 0.1 to 1.0
  fontSize: number;
  rotation: number; // e.g. 45 or 0
  color: string;
  layout: 'center' | 'tile';
}

export interface PageNumberConfig {
  enabled: boolean;
  format: 'page' | 'page_of_total' | 'roman';
  position: 'bottom-center' | 'bottom-right' | 'bottom-left' | 'top-right';
  fontSize: number;
}

export interface ConversionOptions {
  outputFileName: string;
  quality: QualityConfig;
  security: SecurityConfig;
  watermark: WatermarkConfig;
  pageNumber: PageNumberConfig;
  pageSize: 'a4' | 'letter' | 'original' | 'fit-content';
  pageOrientation: 'portrait' | 'landscape' | 'auto';
  margins: 'none' | 'small' | 'standard' | 'large';
  stripMetadata: boolean;
}

export interface ProcessFileItem {
  id: string;
  file: File;
  name: string;
  size: number;
  type: string;
  extension: string;
  category: 'pdf' | 'image' | 'document' | 'code' | 'spreadsheet' | 'presentation';
  status: 'ready' | 'processing' | 'done' | 'error';
  progress?: number;
  previewUrl?: string;
  pageCount?: number;
  selectedPages?: string; // e.g. "all" or "1-3, 5"
  rotation?: number; // 0, 90, 180, 270
  error?: string;
  relativePath?: string;
  folder?: string;
}

// PDF Reader & Editor Annotations
export type EditorTool = 
  | 'select'
  | 'highlight'
  | 'pen'
  | 'text'
  | 'rectangle'
  | 'circle'
  | 'arrow'
  | 'stamp'
  | 'signature'
  | 'redact'
  | 'eraser';

export interface AnnotationPoint {
  x: number;
  y: number;
}

export interface BaseAnnotation {
  id: string;
  pageNumber: number; // 1-based
  color: string;
  opacity: number;
  timestamp: number;
}

export interface StrokeAnnotation extends BaseAnnotation {
  type: 'highlight' | 'pen';
  points: AnnotationPoint[];
  strokeWidth: number;
}

export interface TextAnnotation extends BaseAnnotation {
  type: 'text';
  x: number;
  y: number;
  text: string;
  fontSize: number;
  isBold?: boolean;
}

export interface ShapeAnnotation extends BaseAnnotation {
  type: 'rectangle' | 'circle' | 'arrow' | 'redact';
  x: number;
  y: number;
  width: number;
  height: number;
  strokeWidth: number;
  fillColor?: string;
}

export interface StampAnnotation extends BaseAnnotation {
  type: 'stamp' | 'signature';
  x: number;
  y: number;
  width: number;
  height: number;
  dataUrl?: string;
  text?: string;
}

export type Annotation = 
  | StrokeAnnotation 
  | TextAnnotation 
  | ShapeAnnotation 
  | StampAnnotation;
