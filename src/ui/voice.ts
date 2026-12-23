// Browser speech recognition for voice commands, where the Figma host allows it.
export type VoiceStatus = 'idle' | 'listening' | 'processing' | 'unsupported' | 'error';

export interface VoiceRecognitionEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

export interface VoiceRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: VoiceRecognitionEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
}

export type VoiceRecognitionConstructor = new () => VoiceRecognition;

export function getVoiceRecognitionConstructor(): VoiceRecognitionConstructor | null {
  if (window.isSecureContext === false) return null;
  const speechWindow = window as typeof window & {
    SpeechRecognition?: VoiceRecognitionConstructor;
    webkitSpeechRecognition?: VoiceRecognitionConstructor;
  };
  return speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition || null;
}
