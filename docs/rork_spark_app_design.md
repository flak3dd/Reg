# Product Specification: Sovereign Spark Mobile AI Client

> **Target Platform:** Rork AI App Builder (React Native / Expo SDK 52 + Expo Router v4)  
> **Target Devices:** iOS (iPhone & iPad), Android (Phone & Tablet), Web (PWA)  
> **App Identifier:** `com.sovereign.spark` (`spark-mobile-client`)  
> **Aesthetic Philosophy:** Linear / Apple Intelligence Dark Mode (Obsidian Matte `#09090B`, Precision Borders, Emerald `#10B981` Accents)  
> **Backend Host:** NVIDIA DGX Spark (Blackwell GB10 GPU with Unified High-Bandwidth Memory)  
> **Active Microservices:** vLLM (`:8000`), Krea 2 RAW Image Bridge (`:7860`), ComfyUI (`:8188`), Spark Controller (`:17325`)

---

## 1. Executive Summary & Core Value Proposition

The **Sovereign Spark Mobile Client** is a native, ultra-responsive mobile companion engineered to interface directly with on-premise NVIDIA DGX Spark hardware. It bypasses centralized third-party cloud APIs (OpenAI, Anthropic) in favor of private, low-latency intelligence routed over high-speed local Wi-Fi (`192.168.4.103`) or encrypted peer-to-peer Tailscale mesh (`100.94.45.77`).



### Core Features
1. **Ultra-Low Latency Streaming Chat**: Uncensored pair programming and reasoning powered by `qwen-abliterated` and `gpt-oss` via high-throughput vLLM Server-Sent Events (SSE).
2. **Hands-Free Full-Duplex Voice Mode**: Siri/ChatGPT-style conversational audio interface featuring a reactive breathing audio orb, real-time speech transcription, local text-to-speech synthesis, and instant voice interruption.
3. **Krea 2 Touch Studio & Inpainting**: High-fidelity image synthesis with an interactive touch canvas enabling finger-painted inpaint masks on photos or camera captures.
4. **Autonomous Network Mesh Radar**: Continuous latency probing with automatic zero-config failover between Direct Local LAN and Tailscale VPN.
5. **Local-First Session Vault**: On-device persistent storage for conversation branches, generated artwork, and code snippets.

---

## 2. Visual Language & Design Tokens

The visual design is strictly minimal, dark-mode only, and focused on high information density without visual clutter.

### 2.1 Color Palette
```typescript
export const Colors = {
  background: {
    primary: '#09090B',         // Deep obsidian canvas
    surface: '#121215',          // Elevated cards and panels
    surfaceElevated: '#18181C',  // Modals, dropdowns, popovers
    surfaceActive: '#222227',    // Pressed/active state
  },
  border: {
    default: 'rgba(255, 255, 255, 0.08)',
    active: 'rgba(255, 255, 255, 0.16)',
    focus: 'rgba(16, 185, 129, 0.45)',
  },
  brand: {
    emerald: '#10B981',          // Primary action & active status
    emeraldDim: 'rgba(16, 185, 129, 0.12)',
    emeraldGlow: 'rgba(16, 185, 129, 0.25)',
    sky: '#38BDF8',              // Reasoning trace & thinking state
    skyDim: 'rgba(56, 189, 248, 0.12)',
    amber: '#F59E0B',            // Tailscale mesh fallback & warnings
    rose: '#F43F5E',             // Offline status & mask drawing brush
  },
  text: {
    primary: '#F4F4F5',          // High-contrast primary text
    secondary: '#A1A1AA',        // Subtitles and metadata
    tertiary: '#71717A',         // Placeholders and inactive icons
    code: '#E4E4E7',             // Monospace code blocks
  },
};
```

### 2.2 Typography & Radius
* **Headings**: `System-Bold` / `Outfit-Bold` (20px, 18px, 16px) with `-0.02em` letter tracking.
* **Body**: `System-Regular` / `Outfit-Regular` (15px, line-height 22px).
* **Code / Telemetry**: `JetBrainsMono-Medium` / `Menlo` (13px).
* **Border Radius**:
  * Chips / Badges: `9999px` (Full pill)
  * Cards / Bubbles: `16px`
  * Input Dock / Modals: `20px`

---

## 3. Project File Tree & Architecture

```
spark-mobile/
├── app/
│   ├── _layout.tsx                     # Root layout, ThemeProvider, SafeAreaProvider
│   ├── (tabs)/
│   │   ├── _layout.tsx                 # Tab navigation (Chat, Studio, Telemetry)
│   │   ├── index.tsx                   # Primary vLLM Streaming Chat
│   │   ├── studio.tsx                  # Krea 2 RAW Generator & Touch Inpainter
│   │   └── telemetry.tsx               # GB10 Hardware Gauges & Microservice Health
│   ├── voice.tsx                       # Full-screen conversational Voice Mode modal
│   ├── radar.tsx                       # Mesh network endpoints & route switcher modal
│   └── session/
│       └── [id].tsx                    # Direct link / restored session view
├── components/
│   ├── chat/
│   │   ├── ChatBubble.tsx              # User and assistant message rendering
│   │   ├── ReasoningAccordion.tsx      # Collapsible <think> tag trace disclosure
│   │   ├── CodeBlock.tsx               # Markdown code block with 1-tap copy
│   │   ├── SuggestionStrip.tsx         # Horizontal quick-prompt chips
│   │   └── InputDock.tsx               # Multi-line input with voice & send actions
│   ├── studio/
│   │   ├── TouchInpaintCanvas.tsx      # PanResponder SVG touch mask painter
│   │   ├── AspectRatioPicker.tsx       # 1:1, 9:16, 16:9, 4:5 segmented pill picker
│   │   └── BrushSizeSlider.tsx         # Inpaint brush radius adjustment
│   ├── voice/
│   │   ├── PulsingVoiceOrb.tsx         # Reanimated reactive audio orb
│   │   └── VoiceTranscript.tsx         # Live dual-line speech subtitles
│   ├── telemetry/
│   │   ├── MetricGauge.tsx             # Radial/bar metric for GPU Temp & VRAM
│   │   ├── ServiceCard.tsx             # Status indicators for microservice ports
│   │   └── PingIndicator.tsx           # Colored latency pill badge
│   └── ui/
│       ├── HeaderBar.tsx               # Global top bar with status dot & drawer trigger
│       ├── DrawerMenu.tsx              # Slide-out conversation history drawer
│       └── Toast.tsx                   # Non-blocking notification banner
├── stores/
│   ├── useChatStore.ts                 # Chat messages, sessions, SSE streaming state
│   ├── useStudioStore.ts               # Image synthesis prompts, masks, history
│   ├── useMeshStore.ts                 # Active host, candidate endpoints, auto-failover
│   └── useVoiceStore.ts                # Voice mode states ('listening'|'thinking'|'speaking')
├── services/
│   ├── vllmService.ts                  # Fetch SSE parser for /v1/chat/completions
│   ├── kreaService.ts                  # POST /v1/images/generations client
│   └── meshService.ts                  # Latency pinger & health check probes
├── theme/
│   └── colors.ts                       # Centralized color tokens
└── types/
    └── index.ts                        # TypeScript interfaces for messages, endpoints, sessions
```

---

## 4. Screen-by-Screen Specifications

### 4.1 Root Header (Shared)
* **Left**: Hamburger menu icon (`☰`), opens the slide-out Conversation History Drawer.
* **Center**: `Spark AI` title with a compact badge: `GB10 24GB`.
* **Right**: **Latency Pill Badge** (`● 2ms`):
  * Emerald dot: Direct LAN (`192.168.4.103`).
  * Amber dot: Tailscale Mesh (`100.94.45.77`).
  * Red dot: Offline.
  * Tapping the pill navigates to `app/radar.tsx`.

---

### 4.2 Screen 1: Chat Interface (`app/(tabs)/index.tsx`)
* **Quick-Prompt Strip**:
  * Horizontally scrollable chips above the message list:
    * `⚡ GB10 Specs`
    * `🐍 Python vLLM Client`
    * `🔬 Quantum Error Correction`
    * `🎨 React Native UI Code`
* **Message List (`FlashList` / `FlatList`)**:
  * **User Message**: Compact dark-emerald pill (`#064E3B`), right-aligned.
  * **Assistant Message**: Obsidian card (`#121215`, 1px border `rgba(255,255,255,0.08)`), left-aligned.
  * **Reasoning Accordion**: If the model output contains `<think>...</think>`, it is extracted into a collapsible header styled with sky-blue accents (`💭 Reasoning Trace`). Tapping expands the trace.
  * **Code Blocks**: Embedded inside black containers (`#09090B`) with language labels (`typescript`, `python`) and a 1-tap **Copy** icon button with haptic feedback.
* **Input Dock (`KeyboardAvoidingView` + `SafeAreaView`)**:
  * Mic button on left (launches `app/voice.tsx`).
  * Auto-expanding `TextInput` (`maxHeight: 120`, `paddingVertical: 10`).
  * Emerald send button with arrow icon. Disables when input is empty or streaming.

---

### 4.3 Screen 2: Conversational Voice Mode (`app/voice.tsx`)
* **Presentation**: Full-screen modal with deep obsidian backdrop (`#09090B`).
* **Visual Focus**:
  * Central **Pulsing Voice Orb** (`PulsingVoiceOrb.tsx`):
    * **Listening**: Gentle breathing emerald pulsation (`scale: 1.0 -> 1.1`, period 2.5s).
    * **Thinking**: Faster, swirling cyan/emerald radial gradient.
    * **Speaking**: Audio-reactive frequency ripples.
* **Dual-Line Live Subtitles**:
  * Top line: User's recognized speech (`secondary` text).
  * Bottom line: Assistant's spoken sentence (`primary` text).
* **Barge-in / Voice Interruption**:
  * If the user speaks while the assistant is talking, audio immediately halts (`Speech.stop()`), the assistant's utterance truncates, and the system begins recording the user's new turn.
* **Dismiss Button**: Minimalist pill button at bottom (`End Conversation`).

---

### 4.4 Screen 3: Krea 2 Touch Studio & Inpainting (`app/(tabs)/studio.tsx`)
* **Prompt Dock**:
  * Multi-line text input with preset idea chips ("Cyberpunk street", "Macro water droplet", "Anime studio portrait").
  * **Camera Button**: Captures a live photo via `expo-image-picker`.
  * **Upload Button**: Selects an image from the camera roll.
* **Aspect Ratio Selector**:
  * Segmented pill control: `1:1 (Square)` · `9:16 (Story)` · `16:9 (Cinema)` · `4:5 (Portrait)`.
* **Touch Inpainting Canvas**:
  * Displays the selected or generated image.
  * **Inpaint Mask Toggle**: When active, user can finger-paint directly over the image.
  * Rendered as semi-transparent red brush strokes (`rgba(239, 68, 68, 0.45)`).
  * **Brush Size Slider**: Adjusts stroke width from 10px to 60px.
  * **Clear Mask**: Resets the canvas overlay.
* **Primary Actions**:
  * **Generate Krea 2**: Submits prompt, model (`krea2-raw-fp8`), aspect ratio, and optional mask to `:7860/v1/images/generations`.
  * **Share**: Opens native iOS / Android share sheet using `expo-sharing`.

---

### 4.5 Screen 4: Telemetry & Hardware Radar (`app/(tabs)/telemetry.tsx`)
* **NVIDIA DGX Spark GB10 Gauges**:
  * **GPU Temperature**: Real-time reading (`44°C`). Green (<60°C), Amber (60–75°C), Red (>75°C).
  * **VRAM Gauge**: Bar meter displaying `23.6 / 24.0 GB` (Unified High-Bandwidth Memory).
  * **Power / Clock**: Real-time power consumption.
* **Microservice Cluster Cards**:
  * **Text vLLM (:8000)**: `ONLINE` · `qwen-abliterated` / `gpt-oss`.
  * **Image Bridge (:7860)**: `ONLINE` · `krea2-raw-fp8`.
  * **ComfyUI (:8188)**: `STANDBY` / `READY`.
  * **Telemetry Controller (:17325)**: Host dashboard link.
* **Mesh Routing Manager**:
  * Displays latency ping results for:
    * Direct LAN: `http://192.168.4.103:8000`
    * Secondary LAN: `http://192.168.4.101:8000`
    * Tailscale Mesh: `http://100.94.45.77:8000`
    * Localhost: `http://127.0.0.1:8000`
  * Tap any candidate to immediately force switch routing.

---

## 5. State Management & Store Specifications (Zustand)

### 5.1 Chat Store (`stores/useChatStore.ts`)
```typescript
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useMeshStore } from './useMeshStore';

export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  reasoning?: string;
  timestamp: number;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

interface ChatState {
  sessions: ChatSession[];
  activeSessionId: string | null;
  messages: Record<string, Message[]>; // Keyed by sessionId
  isStreaming: boolean;
  
  // Actions
  createNewSession: () => string;
  selectSession: (id: string) => void;
  deleteSession: (id: string) => void;
  sendMessage: (text: string) => Promise<void>;
  stopStreaming: () => void;
  loadFromStorage: () => Promise<void>;
}

export const useChatStore = create<ChatState>((set, get) => ({
  sessions: [],
  activeSessionId: null,
  messages: {},
  isStreaming: false,

  createNewSession: () => {
    const newId = 'session_' + Date.now();
    const newSession: ChatSession = {
      id: newId,
      title: 'New Conversation',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    set(state => ({
      sessions: [newSession, ...state.sessions],
      activeSessionId: newId,
      messages: { ...state.messages, [newId]: [] },
    }));
    return newId;
  },

  selectSession: (id: string) => set({ activeSessionId: id }),

  deleteSession: (id: string) => {
    set(state => {
      const remainingSessions = state.sessions.filter(s => s.id !== id);
      const remainingMessages = { ...state.messages };
      delete remainingMessages[id];
      return {
        sessions: remainingSessions,
        activeSessionId: remainingSessions.length > 0 ? remainingSessions[0].id : null,
        messages: remainingMessages,
      };
    });
  },

  sendMessage: async (text: string) => {
    let currentSessionId = get().activeSessionId;
    if (!currentSessionId) {
      currentSessionId = get().createNewSession();
    }

    const userMsg: Message = {
      id: 'msg_' + Date.now(),
      role: 'user',
      content: text,
      timestamp: Date.now(),
    };

    const assistantMsgId = 'msg_' + (Date.now() + 1);
    const assistantMsg: Message = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      reasoning: '',
      timestamp: Date.now(),
    };

    set(state => ({
      isStreaming: true,
      messages: {
        ...state.messages,
        [currentSessionId!]: [...(state.messages[currentSessionId!] || []), userMsg, assistantMsg],
      },
    }));

    try {
      const activeHost = useMeshStore.getState().activeHost;
      const response = await fetch(`http://${activeHost}:8000/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'qwen-abliterated',
          messages: [
            { role: 'system', content: 'You are an elite sovereign AI on NVIDIA DGX Spark.' },
            ...(get().messages[currentSessionId!] || []).filter(m => m.id !== assistantMsgId).map(m => ({
              role: m.role,
              content: m.content,
            })),
            { role: 'user', content: text },
          ],
          stream: true,
          temperature: 0.7,
        }),
      });

      if (!response.body) throw new Error('No streaming response body');

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let fullContent = '';
      let reasoning = '';
      let insideThink = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split('\n');

        for (const line of lines) {
          if (line.startsWith('data: ') && line !== 'data: [DONE]') {
            try {
              const data = JSON.parse(line.slice(6));
              const token = data.choices?.[0]?.delta?.content || '';

              if (token.includes('<think>')) {
                insideThink = true;
                continue;
              }
              if (token.includes('</think>')) {
                insideThink = false;
                continue;
              }

              if (insideThink) {
                reasoning += token;
              } else {
                fullContent += token;
              }

              // Update active message in state
              set(state => {
                const sessionMsgs = [...(state.messages[currentSessionId!] || [])];
                const lastIdx = sessionMsgs.findIndex(m => m.id === assistantMsgId);
                if (lastIdx !== -1) {
                  sessionMsgs[lastIdx] = {
                    ...sessionMsgs[lastIdx],
                    content: fullContent,
                    reasoning: reasoning.trim() || undefined,
                  };
                }
                return {
                  messages: { ...state.messages, [currentSessionId!]: sessionMsgs },
                };
              });
            } catch (e) {
              // Ignore partial JSON chunks
            }
          }
        }
      }
    } catch (err) {
      console.error('Streaming error:', err);
    } finally {
      set({ isStreaming: false });
    }
  },

  stopStreaming: () => set({ isStreaming: false }),

  loadFromStorage: async () => {
    try {
      const data = await AsyncStorage.getItem('@spark_chat_data');
      if (data) {
        const parsed = JSON.parse(data);
        set({ sessions: parsed.sessions || [], messages: parsed.messages || {} });
      }
    } catch (e) {
      console.error('Failed to load sessions', e);
    }
  },
}));
```

---

### 5.2 Mesh Network Radar Store (`stores/useMeshStore.ts`)
```typescript
import { create } from 'zustand';

export interface Endpoint {
  name: string;
  host: string;
  port: number;
  latencyMs: number;
  isOnline: boolean;
}

interface MeshState {
  activeHost: string;
  candidates: Endpoint[];
  isProbing: boolean;
  probeAll: () => Promise<void>;
  setActiveHost: (host: string) => void;
}

export const useMeshStore = create<MeshState>((set, get) => ({
  activeHost: '192.168.4.103',
  candidates: [
    { name: 'Direct LAN', host: '192.168.4.103', port: 8000, latencyMs: -1, isOnline: false },
    { name: 'Secondary LAN', host: '192.168.4.101', port: 8000, latencyMs: -1, isOnline: false },
    { name: 'Tailscale Mesh', host: '100.94.45.77', port: 8000, latencyMs: -1, isOnline: false },
    { name: 'Localhost', host: '127.0.0.1', port: 8000, latencyMs: -1, isOnline: false },
  ],
  isProbing: false,

  probeAll: async () => {
    set({ isProbing: true });
    const updated = await Promise.all(
      get().candidates.map(async ep => {
        const start = performance.now();
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 2000);
          const res = await fetch(`http://${ep.host}:${ep.port}/v1/models`, {
            signal: controller.signal,
          });
          clearTimeout(timeout);
          if (res.ok) {
            return { ...ep, latencyMs: Math.round(performance.now() - start), isOnline: true };
          }
        } catch (e) {
          // Endpoint unreachable
        }
        return { ...ep, latencyMs: -1, isOnline: false };
      })
    );

    // Auto-select fastest available endpoint if activeHost is offline
    const currentActive = updated.find(e => e.host === get().activeHost);
    let nextHost = get().activeHost;
    if (!currentActive?.isOnline) {
      const best = updated.filter(e => e.isOnline).sort((a, b) => a.latencyMs - b.latencyMs)[0];
      if (best) nextHost = best.host;
    }

    set({ candidates: updated, activeHost: nextHost, isProbing: false });
  },

  setActiveHost: (host: string) => set({ activeHost: host }),
}));
```

---

## 6. Critical UI Component Implementations

### 6.1 Touch Inpainting Canvas (`components/studio/TouchInpaintCanvas.tsx`)
```typescript
import React, { useState } from 'react';
import { View, Image, StyleSheet, PanResponder, GestureResponderEvent } from 'react-native';
import Svg, { Path } from 'react-native-svg';

interface TouchInpaintCanvasProps {
  imageUri: string | null;
  brushSize: number;
  isMaskEnabled: boolean;
  onMaskChange?: (paths: string[]) => void;
}

export const TouchInpaintCanvas: React.FC<TouchInpaintCanvasProps> = ({
  imageUri,
  brushSize,
  isMaskEnabled,
  onMaskChange,
}) => {
  const [paths, setPaths] = useState<string[]>([]);
  const [currentPath, setCurrentPath] = useState<string>('');

  const panResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => isMaskEnabled,
    onMoveShouldSetPanResponder: () => isMaskEnabled,
    onPanResponderGrant: (evt: GestureResponderEvent) => {
      const { locationX, locationY } = evt.nativeEvent;
      const initialPath = `M ${locationX} ${locationY}`;
      setCurrentPath(initialPath);
    },
    onPanResponderMove: (evt: GestureResponderEvent) => {
      const { locationX, locationY } = evt.nativeEvent;
      setCurrentPath(prev => `${prev} L ${locationX} ${locationY}`);
    },
    onPanResponderRelease: () => {
      if (currentPath) {
        const nextPaths = [...paths, currentPath];
        setPaths(nextPaths);
        setCurrentPath('');
        onMaskChange?.(nextPaths);
      }
    },
  });

  return (
    <View style={styles.container} {...panResponder.panHandlers}>
      {imageUri ? (
        <Image source={{ uri: imageUri }} style={styles.baseImage} resizeMode="contain" />
      ) : (
        <View style={styles.placeholder} />
      )}
      <Svg style={StyleSheet.absoluteFill}>
        {paths.map((p, idx) => (
          <Path
            key={idx}
            d={p}
            stroke="rgba(239, 68, 68, 0.45)"
            strokeWidth={brushSize}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        ))}
        {currentPath ? (
          <Path
            d={currentPath}
            stroke="rgba(239, 68, 68, 0.45)"
            strokeWidth={brushSize}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        ) : null}
      </Svg>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    width: '100%',
    aspectRatio: 1,
    backgroundColor: '#121215',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
  },
  baseImage: {
    width: '100%',
    height: '100%',
  },
  placeholder: {
    flex: 1,
    backgroundColor: '#09090B',
  },
});
```

---

### 6.2 Pulsing Reactive Voice Orb (`components/voice/PulsingVoiceOrb.tsx`)
```typescript
import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withTiming,
  withSequence,
  Easing,
} from 'react-native-reanimated';

interface VoiceOrbProps {
  state: 'listening' | 'thinking' | 'speaking';
}

export const PulsingVoiceOrb: React.FC<VoiceOrbProps> = ({ state }) => {
  const scale = useSharedValue(1);
  const opacity = useSharedValue(0.4);

  useEffect(() => {
    if (state === 'listening') {
      scale.value = withRepeat(
        withTiming(1.15, { duration: 2000, easing: Easing.inOut(Easing.ease) }),
        -1,
        true
      );
      opacity.value = withRepeat(
        withTiming(0.7, { duration: 2000, easing: Easing.inOut(Easing.ease) }),
        -1,
        true
      );
    } else if (state === 'thinking') {
      scale.value = withRepeat(
        withSequence(
          withTiming(1.05, { duration: 600 }),
          withTiming(1.2, { duration: 600 })
        ),
        -1,
        true
      );
      opacity.value = 0.9;
    } else if (state === 'speaking') {
      scale.value = withRepeat(
        withTiming(1.3, { duration: 400, easing: Easing.linear }),
        -1,
        true
      );
      opacity.value = 1.0;
    }
  }, [state]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    opacity: opacity.value,
  }));

  return (
    <View style={styles.wrapper}>
      {/* Outer Glow Ring */}
      <Animated.View style={[styles.glowRing, animatedStyle]} />
      {/* Core Obsidian Orb */}
      <View style={styles.coreOrb} />
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    width: 220,
    height: 220,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glowRing: {
    position: 'absolute',
    width: 200,
    height: 200,
    borderRadius: 100,
    backgroundColor: '#10B981',
    filter: 'blur(30px)',
  },
  coreOrb: {
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: '#121215',
    borderWidth: 2,
    borderColor: 'rgba(16, 185, 129, 0.4)',
    shadowColor: '#10B981',
    shadowOpacity: 0.5,
    shadowRadius: 20,
  },
});
```

---

## 7. Native Device Integrations

* **Haptics (`expo-haptics`)**:
  * Button taps: `Haptics.impactAsync(ImpactFeedbackStyle.Light)`.
  * Image generation completion: `Haptics.notificationAsync(NotificationFeedbackType.Success)`.
  * Route failover trigger: `Haptics.impactAsync(ImpactFeedbackStyle.Medium)`.
* **Speech & TTS (`expo-speech`)**:
  * Assistant responses streamed to speech sentence-by-sentence.
  * Interrupted immediately via `Speech.stop()` upon voice input detection.
* **Camera & Photo Library (`expo-image-picker`)**:
  * High-resolution camera capture with `allowsEditing: true`.
* **Sharing (`expo-sharing`)**:
  * Native sheet for exporting synthesized Krea 2 images.

---

## 8. Expo Configuration (`app.json`)

```json
{
  "expo": {
    "name": "Spark AI",
    "slug": "spark-mobile-client",
    "version": "2.0.0",
    "orientation": "portrait",
    "icon": "./assets/icon.png",
    "userInterfaceStyle": "dark",
    "backgroundColor": "#09090B",
    "splash": {
      "image": "./assets/splash.png",
      "resizeMode": "contain",
      "backgroundColor": "#09090B"
    },
    "ios": {
      "supportsTablet": true,
      "bundleIdentifier": "com.sovereign.spark",
      "infoPlist": {
        "NSCameraUsageDescription": "Spark AI needs camera access for inpainting and image synthesis.",
        "NSMicrophoneUsageDescription": "Spark AI needs microphone access for hands-free voice mode."
      }
    },
    "android": {
      "adaptiveIcon": {
        "foregroundImage": "./assets/adaptive-icon.png",
        "backgroundColor": "#09090B"
      },
      "package": "com.sovereign.spark",
      "permissions": [
        "CAMERA",
        "RECORD_AUDIO",
        "INTERNET",
        "ACCESS_NETWORK_STATE"
      ]
    },
    "plugins": [
      "expo-router",
      [
        "expo-image-picker",
        {
          "photosPermission": "Allow Spark AI to select photos for AI inpainting."
        }
      ]
    ]
  }
}
```

---

## 9. Master Prompt for Rork AI

Copy and paste the following prompt directly into **Rork AI** to build the complete application:

```text
Build a production-grade sovereign mobile AI app named "Spark AI" using React Native, Expo SDK 52, Expo Router v4, and TypeScript.

Aesthetic Guidelines (Linear / Apple Intelligence Dark Mode):
- Background: #09090B (deep obsidian)
- Card Surfaces: #121215 with 1px border rgba(255, 255, 255, 0.08)
- Primary Accent: Emerald #10B981
- Secondary Accents: Sky Blue #38BDF8 (reasoning traces), Amber #F59E0B (mesh warnings)
- Typography: High-contrast white #F4F4F5 and muted zinc #A1A1AA

Screen Structure:
1. (tabs)/index.tsx: Ultra-low latency vLLM streaming chat connecting to http://192.168.4.103:8000/v1/chat/completions (model: qwen-abliterated). Parse Server-Sent Events (SSE). Support collapsible <think>...</think> reasoning trace blocks, markdown code blocks with 1-tap copy buttons, quick-prompt horizontal chips, and auto-expanding input dock with voice modal button.
2. (tabs)/studio.tsx: Krea 2 RAW image generation connecting to http://192.168.4.103:7860/v1/images/generations. Include camera capture (expo-image-picker), photo library picker, aspect ratio segmented selector (1:1, 9:16, 16:9, 4:5), interactive touch inpainting mask canvas with red semi-transparent brush drawing, brush size slider, and native share (expo-sharing).
3. (tabs)/telemetry.tsx: NVIDIA DGX Spark GB10 hardware dashboard. Display GPU Temp (44°C), VRAM bar (23.6 / 24.0 GB), microservice port cards (:8000, :7860, :8188, :17325), and live latency radar for LAN (192.168.4.103) vs Tailscale (100.94.45.77) with auto-failover.
4. voice.tsx: Full-screen conversational Voice Mode modal with an animated breathing reactive voice orb (react-native-reanimated), live speech subtitles, text-to-speech (expo-speech), and barge-in voice interruption.
5. radar.tsx: Network mesh endpoint selector and latency inspector modal.
6. Slide-out session drawer storing conversation history locally using AsyncStorage.

Implement full working Zustand stores (useChatStore, useMeshStore, useStudioStore, useVoiceStore), full TypeScript types, and haptic feedback via expo-haptics. Do NOT use placeholder mock screens or dummy lorem ipsum.
```
