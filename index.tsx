
import React, { useState, useEffect, useRef } from 'react';
import ReactDOM from 'react-dom/client';
import { GoogleGenAI, Modality, LiveServerMessage } from '@google/genai';
import { Peer } from 'peerjs';

// --- 1. TIPOS ---
enum ConnectionStatus {
  DISCONNECTED = 'DISCONNECTED',
  CONNECTING = 'CONNECTING',
  CONNECTED = 'CONNECTED',
  ERROR = 'ERROR'
}

enum SpeakerRole {
  USER = 'USER',
  AI = 'AI'
}

interface TranscriptionItem {
  role: SpeakerRole;
  text: string;
  timestamp: number;
}

// --- 2. UTILIDADES DE AUDIO ---
function encode(bytes: Uint8Array): string {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function decode(base64: string): Uint8Array {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = binaryString.charCodeAt(i);
  return bytes;
}

async function decodeAudioData(data: Uint8Array, ctx: AudioContext, sampleRate: number, numChannels: number): Promise<AudioBuffer> {
  const dataInt16 = new Int16Array(data.buffer);
  const frameCount = dataInt16.length / numChannels;
  const buffer = ctx.createBuffer(numChannels, frameCount, sampleRate);
  for (let channel = 0; channel < numChannels; channel++) {
    const channelData = buffer.getChannelData(channel);
    for (let i = 0; i < frameCount; i++) channelData[i] = dataInt16[i * numChannels + channel] / 32768.0;
  }
  return buffer;
}

function createBlob(data: Float32Array): { data: string; mimeType: string } {
  const int16 = new Int16Array(data.length);
  for (let i = 0; i < data.length; i++) int16[i] = data[i] * 32768;
  return { data: encode(new Uint8Array(int16.buffer)), mimeType: 'audio/pcm;rate=16000' };
}

// --- 3. COMPONENTE LOBBY ---
const Lobby: React.FC<{ onJoin: (c: string, r: string) => void }> = ({ onJoin }) => {
  const [callsign, setCallsign] = useState('');
  const [roomKey, setRoomKey] = useState('');

  const generateCode = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let res = '';
    for (let i = 0; i < 6; i++) res += chars.charAt(Math.floor(Math.random() * chars.length));
    setRoomKey(res);
  };

  return (
    <div className="flex flex-col items-center justify-center p-8 bg-[#111] border-2 border-zinc-800 rounded-3xl shadow-2xl max-w-sm w-full font-mono">
      <div className="mb-8 text-center">
        <div className="text-amber-500 font-black text-3xl mb-1 tracking-tighter">G-TAC COMM</div>
        <div className="text-zinc-500 text-[10px] uppercase tracking-[0.3em]">Sistema de Enlace P2P</div>
      </div>
      <form className="w-full space-y-6" onSubmit={(e) => { e.preventDefault(); if(callsign && roomKey) onJoin(callsign, roomKey); }}>
        <div className="space-y-2">
          <label className="text-zinc-500 text-[10px] uppercase font-bold ml-1 tracking-widest">Nombre Clave (Callsign)</label>
          <input type="text" placeholder="Ej: HALCON-1" className="tactical-input" value={callsign} onChange={e => setCallsign(e.target.value.toUpperCase())} maxLength={10} required />
        </div>
        <div className="space-y-2">
          <div className="flex justify-between items-end mb-1 px-1">
            <label className="text-zinc-500 text-[10px] uppercase font-bold tracking-widest">Frecuencia (Sala)</label>
            <button type="button" onClick={generateCode} className="text-[10px] text-amber-500 hover:text-white transition-colors font-bold border border-amber-500/30 px-2 py-0.5 rounded">AUTO-GENERAR</button>
          </div>
          <input type="text" placeholder="Ej: XJ9-K2" className="tactical-input" value={roomKey} onChange={e => setRoomKey(e.target.value.toUpperCase())} maxLength={12} required />
        </div>
        <button type="submit" className="w-full bg-amber-600 hover:bg-amber-500 text-black font-black py-4 rounded-xl transition-all active:scale-95 shadow-lg uppercase tracking-widest">Inicializar Enlace</button>
      </form>
    </div>
  );
};

// --- 4. APLICACIÓN PRINCIPAL ---
const App: React.FC = () => {
  const [session, setSession] = useState<{ callsign: string, roomKey: string } | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>(ConnectionStatus.DISCONNECTED);
  const [isMuted, setIsMuted] = useState(true);
  const [isHandsFree, setIsHandsFree] = useState(false);
  const [transcriptions, setTranscriptions] = useState<TranscriptionItem[]>([]);
  const [isAISpeaking, setIsAISpeaking] = useState(false);
  const [isUserSpeaking, setIsUserSpeaking] = useState(false);

  const audioInRef = useRef<AudioContext | null>(null);
  const audioOutRef = useRef<AudioContext | null>(null);
  const sessionRef = useRef<any>(null);

  const connect = async (callsign: string, roomKey: string) => {
    setStatus(ConnectionStatus.CONNECTING);
    setSession({ callsign, roomKey });
    
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY || '' });
      audioInRef.current = new AudioContext({ sampleRate: 16000 });
      audioOutRef.current = new AudioContext({ sampleRate: 24000 });
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      const live = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-09-2025',
        callbacks: {
          onopen: () => setStatus(ConnectionStatus.CONNECTED),
          onmessage: async (msg) => {
            const data = msg.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (data && audioOutRef.current) {
              setIsAISpeaking(true);
              const buf = await decodeAudioData(decode(data), audioOutRef.current, 24000, 1);
              const source = audioOutRef.current.createBufferSource();
              source.buffer = buf;
              source.connect(audioOutRef.current.destination);
              source.onended = () => setIsAISpeaking(false);
              source.start();
            }
            if (msg.serverContent?.outputTranscription) {
              setTranscriptions(p => [...p, { role: SpeakerRole.AI, text: msg.serverContent!.outputTranscription!.text, timestamp: Date.now() }]);
            }
          }
        },
        config: { 
            responseModalities: [Modality.AUDIO], 
            systemInstruction: `Comando central. Hablas con ${callsign} en sala ${roomKey}. Mensajes muy cortos y estilo táctico militar. Siempre termina con 'cambio'.`,
            inputAudioTranscription: {}, 
            outputAudioTranscription: {} 
        }
      });
      sessionRef.current = live;

      const src = audioInRef.current.createMediaStreamSource(stream);
      const proc = audioInRef.current.createScriptProcessor(4096, 1, 1);
      proc.onaudioprocess = (e) => {
        if (isMuted && !isHandsFree) {
            setIsUserSpeaking(false);
            return;
        }
        setIsUserSpeaking(true);
        const pcm = createBlob(e.inputBuffer.getChannelData(0));
        sessionRef.current?.then((s:any) => s.sendRealtimeInput({ media: pcm }));
      };
      src.connect(proc);
      proc.connect(audioInRef.current.destination);

    } catch (e) { setStatus(ConnectionStatus.ERROR); }
  };

  if (!session) return <Lobby onJoin={connect} />;

  return (
    <div className="flex flex-col items-center p-4">
      <div className="relative w-80 h-[640px] brushed-metal rounded-[60px] border-[8px] border-zinc-800 shadow-2xl flex flex-col items-center p-6 select-none">
        
        {/* Antena */}
        <div className="absolute top-[-50px] right-16 w-10 h-44 bg-zinc-900 rounded-t-xl border-x-4 border-zinc-800 -z-10 shadow-lg"></div>

        {/* Pantalla LCD */}
        <div className="w-full h-48 bg-[#0a150a] border-4 border-zinc-950 rounded-2xl mt-8 p-4 font-mono text-[#4ade80] overflow-hidden relative shadow-inner">
          <div className="flex justify-between text-[9px] uppercase font-black opacity-60 mb-1">
            <span className="animate-pulse">Link: {status === ConnectionStatus.CONNECTED ? 'ONLINE' : '...'}</span>
            <span>FRQ: {session.roomKey}</span>
          </div>
          <div className="border-b border-green-500/20 pb-1 mb-2">
            <span className="text-amber-500 text-xs font-bold uppercase">ID: {session.callsign}</span>
          </div>
          <div className="h-24 overflow-y-auto text-[10px] custom-scrollbar leading-tight italic">
            {transcriptions.slice(-3).map((t, i) => (
              <div key={i} className="mb-1"><span className="font-bold uppercase text-amber-500">BASE:</span> {t.text}</div>
            ))}
            {transcriptions.length === 0 && <div className="opacity-30 animate-pulse uppercase">Escuchando frecuencia...</div>}
          </div>
          <div className="absolute bottom-2 right-4 flex space-x-2">
            <div className={`w-2 h-2 rounded-full ${isUserSpeaking ? 'bg-red-500 shadow-[0_0_8px_red]' : 'bg-zinc-800'}`}></div>
            <div className={`w-2 h-2 rounded-full ${isAISpeaking ? 'bg-amber-500 shadow-[0_0_8px_orange]' : 'bg-zinc-800'}`}></div>
          </div>
        </div>

        {/* Botón Mano Alzada */}
        <div className="w-full mt-4 flex justify-end">
          <button 
            onClick={() => { setIsHandsFree(!isHandsFree); }}
            className={`flex items-center space-x-2 px-3 py-1.5 rounded-lg border transition-all ${isHandsFree ? 'bg-amber-600/20 border-amber-500 text-amber-500 shadow-lg' : 'bg-zinc-800 border-zinc-700 text-zinc-500'}`}
          >
            <span className="text-[9px] font-black uppercase tracking-tighter">Mano Alzada</span>
            <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${isHandsFree ? 'bg-amber-500 border-amber-400' : 'border-zinc-600'}`}>
              {isHandsFree && <div className="w-1.5 h-1.5 bg-black rounded-full"></div>}
            </div>
          </button>
        </div>

        {/* Rejilla Altavoz */}
        <div className="w-full grid grid-cols-6 gap-3 mt-4 opacity-10 px-8">
          {Array.from({ length: 24 }).map((_, i) => <div key={i} className="w-2 h-2 bg-black rounded-full"></div>)}
        </div>

        {/* Botón PTT Central */}
        <div className="mt-8 mb-4 relative">
          <button
            onMouseDown={() => { if(!isHandsFree) setIsMuted(false); }}
            onMouseUp={() => { if(!isHandsFree) setIsMuted(true); }}
            onTouchStart={(e) => { e.preventDefault(); if(!isHandsFree) setIsMuted(false); }}
            onTouchEnd={(e) => { e.preventDefault(); if(!isHandsFree) setIsMuted(true); }}
            disabled={status !== ConnectionStatus.CONNECTED || isHandsFree}
            className={`w-36 h-36 rounded-full border-[10px] transition-all flex flex-col items-center justify-center ${
              status !== ConnectionStatus.CONNECTED || isHandsFree ? 'bg-zinc-800 border-zinc-900 cursor-not-allowed opacity-50' : 
              !isMuted ? 'bg-red-700 border-red-900 scale-95 shadow-inner' : 'bg-red-600 border-red-800 shadow-2xl active:scale-95'
            }`}
          >
            <span className="text-white text-3xl font-black tracking-widest drop-shadow-md">PTT</span>
            <span className="text-white/40 text-[9px] font-bold uppercase mt-1">Transmitir</span>
          </button>
          {(isUserSpeaking) && (
            <div className="absolute -top-4 left-1/2 -translate-x-1/2 bg-red-500 text-white text-[10px] px-3 py-1 rounded-full font-bold animate-bounce shadow-lg">TRANSMITIENDO</div>
          )}
        </div>

        {/* Footer */}
        <div className="mt-auto w-full flex justify-between items-center p-4 bg-black/40 rounded-3xl border border-white/5">
          <button onClick={() => window.location.reload()} className="text-red-500 text-[9px] font-black uppercase hover:underline">Reiniciar</button>
          <div className="text-zinc-600 text-[9px] font-bold text-right uppercase">GTAC-X8<br/>Multi-Node</div>
        </div>
      </div>
    </div>
  );
};

const rootElement = document.getElementById('root');
if (rootElement) {
  const root = ReactDOM.createRoot(rootElement);
  root.render(<App />);
}
