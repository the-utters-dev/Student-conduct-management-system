import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

export interface CapturedPhoto {
  file: File;
  previewUrl: string;
}

interface PhotoCaptureProps {
  schoolName: string;
  entryType: "deduction" | "restoration" | "good_deed";
  photos: CapturedPhoto[];
  autoOpenCamera?: boolean;
  onChange: (photos: CapturedPhoto[]) => void;
  onProcessingChange?: (processing: boolean) => void;
  onError?: (message: string | null) => void;
}

async function resizeAndStamp(file: File, schoolName: string): Promise<CapturedPhoto> {
  if (!file.type.startsWith("image/")) throw new Error("Please choose an image.");
  const sourceUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not read that photo."));
      img.src = sourceUrl;
    });
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare the photo.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const stamp = `${schoolName} · ${new Date().toLocaleDateString("en-GB")} · ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
    context.save();
    context.font = `600 ${Math.max(12, Math.round(canvas.width * 0.018))}px sans-serif`;
    const padding = Math.max(8, canvas.width * 0.018);
    const boxHeight = Math.max(34, canvas.width * 0.055);
    context.fillStyle = "rgba(0, 0, 0, 0.68)";
    context.fillRect(0, canvas.height - boxHeight, canvas.width, boxHeight);
    context.fillStyle = "#ffffff";
    context.textBaseline = "middle";
    context.fillText(stamp, padding, canvas.height - boxHeight / 2, canvas.width - padding * 2);
    context.restore();

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Could not prepare the photo.")), "image/jpeg", 0.8);
    });
    const stampedFile = new File([blob], `evidence-${crypto.randomUUID()}.jpg`, { type: "image/jpeg" });
    return { file: stampedFile, previewUrl: URL.createObjectURL(blob) };
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}

export function PhotoCapture({ schoolName, entryType, photos, onChange, onProcessingChange, onError, autoOpenCamera = false }: PhotoCaptureProps) {
  const [activePhoto, setActivePhoto] = useState<CapturedPhoto | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!autoOpenCamera) return undefined;
    const timer = window.setTimeout(() => cameraRef.current?.click(), 150);
    return () => window.clearTimeout(timer);
  }, [autoOpenCamera]);


  async function addFiles(files: FileList | null) {
    if (!files) return;
    const remaining = 3 - photos.length;
    if (remaining <= 0) {
      toast.error("You can attach up to 3 photos.");
      return;
    }
    const accepted = Array.from(files).slice(0, remaining);
    try {
      const captured = await Promise.all(accepted.map((file) => resizeAndStamp(file, schoolName)));
      onChange([...photos, ...captured]);
    } catch (error) {
      toast.error((error as Error).message);
    }
  }

  function removePhoto(index: number) {
    const removed = photos[index];
    if (removed) URL.revokeObjectURL(removed.previewUrl);
    onChange(photos.filter((_, photoIndex) => photoIndex !== index));
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => cameraRef.current?.click()}
          className="rounded-xl bg-brand px-3 py-2 text-sm font-semibold text-on-brand"
          disabled={photos.length >= 3}
        >
          Take photo
        </button>
        <button
          type="button"
          onClick={() => galleryRef.current?.click()}
          className="rounded-xl border border-hairline px-3 py-2 text-sm font-semibold text-ink"
          disabled={photos.length >= 3}
        >
          Choose from gallery
        </button>
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(event) => void addFiles(event.target.files)}
        />
        <input
          ref={galleryRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(event) => void addFiles(event.target.files)}
        />
      </div>
      <p className="mt-2 text-xs text-soft">
        {entryType === "good_deed"
          ? "Photos of achievements are welcome. Blur other students' faces."
          : "Photograph the evidence, not the student. Blur other students' faces."}
      </p>
      {photos.length > 0 && (
        <div className="mt-3 grid grid-cols-3 gap-2">
          {photos.map((photo, index) => (
            <div key={photo.previewUrl} className="relative overflow-hidden rounded-xl ring-1 ring-hairline">
              <button type="button" onClick={() => setActivePhoto(photo)} className="block aspect-square w-full">
                <img src={photo.previewUrl} alt={`Evidence photo ${index + 1}`} className="h-full w-full object-cover" />
              </button>
              <button
                type="button"
                onClick={() => removePhoto(index)}
                aria-label={`Remove photo ${index + 1}`}
                className="absolute right-1 top-1 grid h-7 w-7 place-items-center rounded-full bg-black/75 text-lg font-bold text-white"
              >
                ×
              </button>
              <button
                type="button"
                onClick={() => setActivePhoto(photo)}
                className="absolute bottom-1 left-1 rounded-md bg-black/75 px-2 py-1 text-[10px] font-semibold text-white"
              >
                Blur faces / area
              </button>
            </div>
          ))}
        </div>
      )}
      {activePhoto && (
        <BlurEditor
          photo={activePhoto}
          onCancel={() => setActivePhoto(null)}
          onDone={(updated) => {
            onChange(photos.map((photo) => photo.previewUrl === activePhoto.previewUrl ? updated : photo));
            setActivePhoto(null);
          }}
        />
      )}
    </div>
  );
}

function BlurEditor({
  photo,
  onCancel,
  onDone,
}: {
  photo: CapturedPhoto;
  onCancel: () => void;
  onDone: (photo: CapturedPhoto) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const image = new Image();
    image.onload = () => {
      const maxWidth = Math.min(window.innerWidth - 48, 900);
      const scale = Math.min(1, maxWidth / image.width);
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
      setLoaded(true);
    };
    image.src = photo.previewUrl;
  }, [photo.previewUrl]);

  function paint(clientX: number, clientY: number) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    context.save();
    context.filter = "blur(10px)";
    context.drawImage(canvas, x - 24, y - 24, 48, 48, x - 24, y - 24, 48, 48);
    context.restore();
  }

  function finish() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      URL.revokeObjectURL(photo.previewUrl);
      onDone({
        file: new File([blob], photo.file.name, { type: "image/jpeg" }),
        previewUrl: URL.createObjectURL(blob),
      });
    }, "image/jpeg", 0.8);
  }

  return (
    <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-black/90 p-4">
      <p className="mb-3 text-sm text-white">Drag across the areas you want to blur</p>
      <canvas
        ref={canvasRef}
        className="max-h-[70vh] max-w-full touch-none rounded-lg"
        onPointerDown={(event) => {
          drawingRef.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          paint(event.clientX, event.clientY);
        }}
        onPointerMove={(event) => {
          if (drawingRef.current) paint(event.clientX, event.clientY);
        }}
        onPointerUp={() => { drawingRef.current = false; }}
        onPointerCancel={() => { drawingRef.current = false; }}
      />
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={onCancel} className="rounded-xl border border-white/40 px-4 py-2 text-sm text-white">Cancel</button>
        <button type="button" onClick={finish} disabled={!loaded} className="rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-on-brand disabled:opacity-50">Done</button>
      </div>
    </div>
  );
}
