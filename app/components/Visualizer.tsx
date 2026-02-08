"use client";

import React, { useRef, useState, useEffect, useCallback } from "react";

// Logging utility
const log = (category: string, message: string, data?: unknown) => {
    const timestamp = new Date().toISOString();
    console.log(`[${timestamp}] [${category}] ${message}`, data ?? "");
};

// Default settings
const DEFAULT_SETTINGS = {
    // Wave
    waveColor: "#ffffff",
    waveThickness: 3,
    waveRadius: 150,
    waveSensitivity: 1.0,
    waveSmoothness: 0.85,

    // Background
    bgColor: "#000000",
    bgDimming: 0,
    bgWidth: 100,
    bgHeight: 100,
    bgPosX: 50,
    bgPosY: 50,

    // Foreground
    fgWidth: 250,
    fgHeight: 250,
    fgPosX: 50,
    fgPosY: 50,
    fgOpacity: 1.0,
};

// Beat detection configuration
const BEAT_CONFIG = {
    BASS_START: 0,
    BASS_END: 8,
    MID_LOW_START: 8,
    MID_LOW_END: 20,
    VOCAL_START: 20, // Vocal frequency range start (approx 200Hz)
    VOCAL_END: 50,   // Vocal frequency range end (approx 2kHz)
    BEAT_THRESHOLD_MULTIPLIER: 1.4,
    MIN_BEAT_THRESHOLD: 100,
    ATTACK_SPEED: 0.5,
    DECAY_SPEED: 0.1,
    HISTORY_SIZE: 60,
    HIGH_FREQ_DAMPEN: 0.3,
    MAX_PEAK_DURATION_MS: 2000, // 2 seconds max before forced decay
    FORCED_DECAY_DURATION_MS: 500, // Smooth decay over 500ms
    HIGH_THRESHOLD: 80, // Value above which is considered "high"
    MAX_AMPLITUDE_RATIO: 0.6, // Hard clamp: max amplitude = 60% of base radius
};

interface Settings {
    waveColor: string;
    waveThickness: number;
    waveRadius: number;
    waveSensitivity: number;
    waveSmoothness: number;
    bgColor: string;
    bgDimming: number;
    bgWidth: number;
    bgHeight: number;
    bgPosX: number;
    bgPosY: number;
    fgWidth: number;
    fgHeight: number;
    fgPosX: number;
    fgPosY: number;
    fgOpacity: number;
}

const Visualizer = () => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const audioRef = useRef<HTMLAudioElement>(null);
    const requestRef = useRef<number | null>(null);
    const audioContextRef = useRef<AudioContext | null>(null);
    const analyserRef = useRef<AnalyserNode | null>(null);
    const dataArrayRef = useRef<Uint8Array | null>(null);
    const bgImageRef = useRef<HTMLImageElement | null>(null);
    const fgImageRef = useRef<HTMLImageElement | null>(null);

    // Smoothed values for wave
    const smoothedBarsRef = useRef<Float32Array | null>(null);
    // Track when each bin first went high (for forced decay)
    const peakStartTimeRef = useRef<Float32Array | null>(null);

    const energyHistoryRef = useRef<number[]>([]);
    const lastBeatTimeRef = useRef<number>(0);
    const beatPulseRef = useRef<number>(0);

    // Transient detection: track previous frame energy
    const previousEnergyRef = useRef<number>(0);
    const transientIntensityRef = useRef<number>(0);

    // Auto-reset cycle: track when the current 2-second cycle started
    const cycleStartTimeRef = useRef<number>(0);
    const CYCLE_DURATION_MS = 2000; // Reset every 2 seconds

    const timeRef = useRef<number>(0);

    // State
    const [audioSrc, setAudioSrc] = useState<string | null>(null);
    const [backgroundImage, setBackgroundImage] = useState<string | null>(null);
    const [foregroundImage, setForegroundImage] = useState<string | null>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [isAudioInitialized, setIsAudioInitialized] = useState(false);
    const [visualizationMode, setVisualizationMode] = useState<"wave" | "bars">("wave");

    // Editor settings
    const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);

    // Update a single setting
    const updateSetting = <K extends keyof Settings>(key: K, value: Settings[K]) => {
        log("EDITOR", `Setting changed: ${key}`, { value });
        setSettings(prev => ({ ...prev, [key]: value }));
    };

    // Reset to defaults
    const resetSettings = () => {
        log("EDITOR", "Reset to defaults");
        setSettings(DEFAULT_SETTINGS);
    };

    // Initialize Audio Context
    const initializeAudio = useCallback(() => {
        if (!audioRef.current) {
            log("AUDIO", "Audio element not found");
            return;
        }
        if (audioContextRef.current) {
            log("AUDIO", "Audio context already initialized");
            return;
        }

        log("AUDIO", "Initializing AudioContext...");

        const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const audioCtx = new AudioContextClass();
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.4;

        log("AUDIO", "Analyser created", {
            fftSize: analyser.fftSize,
            frequencyBinCount: analyser.frequencyBinCount,
        });

        const source = audioCtx.createMediaElementSource(audioRef.current);
        source.connect(analyser);
        analyser.connect(audioCtx.destination);

        audioContextRef.current = audioCtx;
        analyserRef.current = analyser;
        dataArrayRef.current = new Uint8Array(analyser.frequencyBinCount);
        smoothedBarsRef.current = new Float32Array(analyser.frequencyBinCount);
        peakStartTimeRef.current = new Float32Array(analyser.frequencyBinCount);
        setIsAudioInitialized(true);

        log("AUDIO", "AudioContext initialized successfully");
    }, []);

    // Handle audio file upload
    const handleAudioUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            log("UPLOAD", "Audio file selected", { name: file.name });
            const url = URL.createObjectURL(file);
            setAudioSrc(url);
            setIsPlaying(false);
            energyHistoryRef.current = [];
            beatPulseRef.current = 0;
        }
    };

    // Handle image uploads
    const handleImageUpload = (
        e: React.ChangeEvent<HTMLInputElement>,
        type: "background" | "foreground"
    ) => {
        const file = e.target.files?.[0];
        if (file) {
            log("UPLOAD", `${type} image selected`, { name: file.name });
            const url = URL.createObjectURL(file);

            const img = new Image();
            img.onload = () => {
                log("IMAGE", `${type} image loaded`, { width: img.width, height: img.height });
                if (type === "background") {
                    bgImageRef.current = img;
                    setBackgroundImage(url);
                } else {
                    fgImageRef.current = img;
                    setForegroundImage(url);
                }
            };
            img.src = url;
        }
    };

    // Clear image
    const clearImage = (type: "background" | "foreground") => {
        log("EDITOR", `Clear ${type} image`);
        if (type === "background") {
            bgImageRef.current = null;
            setBackgroundImage(null);
        } else {
            fgImageRef.current = null;
            setForegroundImage(null);
        }
    };

    // Toggle play/pause
    const togglePlay = async () => {
        if (!audioRef.current || !audioSrc) {
            log("PLAYBACK", "Cannot play: no audio source");
            return;
        }

        if (!audioContextRef.current) {
            initializeAudio();
        }

        if (audioContextRef.current?.state === "suspended") {
            await audioContextRef.current.resume();
        }

        if (isPlaying) {
            audioRef.current.pause();
            log("PLAYBACK", "Audio paused");
        } else {
            await audioRef.current.play();
            log("PLAYBACK", "Audio playing");
        }
        setIsPlaying(!isPlaying);
    };

    // Calculate band energy
    const calculateBandEnergy = (data: Uint8Array, start: number, end: number): number => {
        let sum = 0;
        for (let i = start; i < end && i < data.length; i++) {
            sum += data[i];
        }
        return sum / (end - start);
    };

    // Dynamic threshold
    const getDynamicThreshold = (currentEnergy: number): number => {
        const history = energyHistoryRef.current;
        history.push(currentEnergy);
        if (history.length > BEAT_CONFIG.HISTORY_SIZE) {
            history.shift();
        }
        const avgEnergy = history.reduce((a, b) => a + b, 0) / history.length;
        return Math.max(avgEnergy * BEAT_CONFIG.BEAT_THRESHOLD_MULTIPLIER, BEAT_CONFIG.MIN_BEAT_THRESHOLD);
    };

    // Detect beat
    const detectBeat = (data: Uint8Array): boolean => {
        const now = performance.now();
        const bassEnergy = calculateBandEnergy(data, BEAT_CONFIG.BASS_START, BEAT_CONFIG.BASS_END);
        const midLowEnergy = calculateBandEnergy(data, BEAT_CONFIG.MID_LOW_START, BEAT_CONFIG.MID_LOW_END);
        const combinedEnergy = bassEnergy * 1.5 + midLowEnergy * 0.5;
        const threshold = getDynamicThreshold(combinedEnergy);
        const minBeatInterval = 100;
        const timeSinceLastBeat = now - lastBeatTimeRef.current;

        if (combinedEnergy > threshold && timeSinceLastBeat > minBeatInterval) {
            lastBeatTimeRef.current = now;
            log("BEAT", "Beat detected!", { energy: combinedEnergy.toFixed(1), threshold: threshold.toFixed(1) });
            return true;
        }
        return false;
    };

    // Draw wave-style visualizer
    const draw = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;

        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;

        const cx = canvas.width / 2;
        // Continuous vertical oscillation + beat bounce
        const continuousFloat = Math.sin(timeRef.current * 2) * 20; // Gentle 20px continuous float
        const beatBounce = beatPulseRef.current * 40; // Beat-triggered bounce
        const cy = (canvas.height / 2) - continuousFloat - beatBounce;
        const now = performance.now();

        // Update time
        timeRef.current += 0.016;

        // 1. Clear & Background color
        ctx.fillStyle = settings.bgColor;
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Background image with custom dimensions and position
        if (bgImageRef.current) {
            const img = bgImageRef.current;
            const dw = (canvas.width * settings.bgWidth) / 100;
            const dh = (canvas.height * settings.bgHeight) / 100;
            const dx = (canvas.width * settings.bgPosX / 100) - dw / 2;
            const dy = (canvas.height * settings.bgPosY / 100) - dh / 2;

            ctx.drawImage(img, dx, dy, dw, dh);
        }

        // Background dimming overlay
        if (settings.bgDimming > 0) {
            ctx.fillStyle = `rgba(0, 0, 0, ${settings.bgDimming})`;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
        }

        // 2. Direct energy wave visualization
        if (analyserRef.current && dataArrayRef.current && smoothedBarsRef.current) {
            // @ts-expect-error - Uint8Array type mismatch in TS5
            analyserRef.current.getByteFrequencyData(dataArrayRef.current);

            const data = dataArrayRef.current;
            const smoothed = smoothedBarsRef.current;
            const bufferLength = analyserRef.current.frequencyBinCount;

            // Beat detection for base radius pulse
            const isBeat = detectBeat(data);
            if (isBeat) {
                beatPulseRef.current = 1.0;
            } else {
                beatPulseRef.current *= 0.94;
            }

            // === 2-SECOND AUTO-RESET CYCLE ===
            // Initialize cycle start time
            if (cycleStartTimeRef.current === 0) {
                cycleStartTimeRef.current = now;
            }

            const cycleElapsed = now - cycleStartTimeRef.current;

            // Check if 2 seconds have passed OR if a beat detected after pause
            if (cycleElapsed >= CYCLE_DURATION_MS) {
                // Reset all smoothed values to 0 (stop/pause effect)
                for (let j = 0; j < bufferLength; j++) {
                    smoothed[j] = 0;
                }
                // Restart cycle from current beat
                cycleStartTimeRef.current = now;
            }

            const baseRadius = settings.waveRadius;
            const maxAmplitude = baseRadius * BEAT_CONFIG.MAX_AMPLITUDE_RATIO;

            // === PROCESS EACH WAVE STRAND - DIRECT ENERGY MAPPING ===
            for (let i = 0; i < bufferLength; i++) {
                // Get raw frequency value
                let rawVal = data[i];

                // REMOVE VOCALS: zero out vocal frequency range
                if (i >= BEAT_CONFIG.VOCAL_START && i < BEAT_CONFIG.VOCAL_END) {
                    rawVal = 0; // Completely remove vocal frequencies
                } else if (i >= BEAT_CONFIG.VOCAL_END) {
                    rawVal *= BEAT_CONFIG.HIGH_FREQ_DAMPEN; // Dampen high frequencies
                } else if (i >= BEAT_CONFIG.BASS_END) {
                    rawVal *= 0.9; // Slight dampen for mid-low
                }

                // Apply sensitivity
                rawVal *= settings.waveSensitivity;

                // Hard clamp to max
                rawVal = Math.min(rawVal, 255);

                const current = smoothed[i];

                // === SIMPLE ATTACK-DECAY SMOOTHING ===
                // Decay only when audio energy decreases
                if (rawVal > current) {
                    // Fast attack - rise quickly to match energy
                    smoothed[i] = current + (rawVal - current) * BEAT_CONFIG.ATTACK_SPEED;
                } else {
                    // Smooth decay - fall when energy drops
                    smoothed[i] = current + (rawVal - current) * BEAT_CONFIG.DECAY_SPEED;
                }

                // Clamp final value
                smoothed[i] = Math.max(0, Math.min(smoothed[i], 255));
            }

            // === DRAW VISUALIZATION ===
            if (visualizationMode === "bars") {
                // === BARS MODE ===
                const barCount = Math.floor(bufferLength / 2);
                const barWidth = 3;

                for (let i = 0; i < barCount; i++) {
                    const val = smoothed[i * 2] / 255;
                    const rawAmplitude = val * 150;
                    const amplitude = Math.min(rawAmplitude, maxAmplitude);

                    const angle = (i / barCount) * Math.PI * 2;

                    if (amplitude > 2) {
                        ctx.save();
                        ctx.translate(cx, cy);
                        ctx.rotate(angle);

                        // Draw bar from base radius outward
                        const opacity = 0.4 + val * 0.6;
                        ctx.fillStyle = settings.waveColor.replace(')', `, ${opacity})`).replace('rgb', 'rgba');
                        if (!settings.waveColor.includes('rgb')) {
                            ctx.fillStyle = settings.waveColor;
                            ctx.globalAlpha = opacity;
                        }

                        ctx.fillRect(-barWidth / 2, baseRadius, barWidth, amplitude);
                        ctx.globalAlpha = 1;
                        ctx.restore();
                    }
                }
            } else {
                // === BLOB + WAVE MODE ===
                // Organic blob shape that reacts to audio
                ctx.beginPath();
                ctx.strokeStyle = settings.waveColor;
                ctx.lineWidth = settings.waveThickness;
                ctx.lineCap = "round";
                ctx.lineJoin = "round";

                const points: { x: number; y: number }[] = [];
                const numPoints = 64; // Smooth blob with 64 points
                const time = timeRef.current;

                // Noise function for organic blob deformation
                const noise = (x: number, y: number, t: number): number => {
                    // Multi-layered noise for organic movement
                    const n1 = Math.sin(x * 2.5 + t * 0.8) * Math.cos(y * 2.5 + t * 0.6);
                    const n2 = Math.sin(x * 4.2 + t * 1.2) * Math.cos(y * 3.8 - t * 0.9) * 0.5;
                    const n3 = Math.sin(x * 7.1 - t * 0.5) * Math.cos(y * 6.3 + t * 0.7) * 0.25;
                    return (n1 + n2 + n3) / 1.75; // Normalized to ~[-1, 1]
                };

                for (let i = 0; i < numPoints; i++) {
                    const angle = (i / numPoints) * Math.PI * 2;

                    // Get corresponding audio amplitude from frequency bins
                    const binIndex = Math.floor((i / numPoints) * bufferLength);
                    const val = smoothed[binIndex] / 255;
                    const rawAmplitude = val * 150;
                    const audioAmplitude = Math.min(rawAmplitude, maxAmplitude);

                    // Calculate blob deformation using noise
                    const nx = Math.cos(angle);
                    const ny = Math.sin(angle);
                    const blobOffset = noise(nx * 3, ny * 3, time) * 30; // Blob deformation up to 30px

                    // Combine: base + audio amplitude + blob deformation
                    const r = baseRadius + audioAmplitude + blobOffset;

                    points.push({
                        x: cx + Math.cos(angle) * r,
                        y: cy + Math.sin(angle) * r,
                    });
                }

                // Close the loop
                if (points.length > 0) {
                    points.push(points[0]);
                }

                // Draw smooth curve through points
                if (points.length > 2) {
                    ctx.moveTo(points[0].x, points[0].y);

                    for (let i = 0; i < points.length - 1; i++) {
                        const p0 = points[i === 0 ? points.length - 2 : i - 1];
                        const p1 = points[i];
                        const p2 = points[i + 1];
                        const p3 = points[(i + 2) % points.length];

                        const cp1x = p1.x + (p2.x - p0.x) / 6;
                        const cp1y = p1.y + (p2.y - p0.y) / 6;
                        const cp2x = p2.x - (p3.x - p1.x) / 6;
                        const cp2y = p2.y - (p3.y - p1.y) / 6;

                        ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
                    }

                    ctx.closePath();

                    // Fill with black
                    ctx.fillStyle = "#000000";
                    ctx.fill();

                    // Neon glow effect on stroke
                    ctx.shadowColor = settings.waveColor;
                    ctx.shadowBlur = 20;
                    ctx.stroke();
                    ctx.shadowBlur = 0;

                    // === NEON SPARKLES INSIDE THE BLOB ===
                    const sparkleCount = 30;
                    for (let s = 0; s < sparkleCount; s++) {
                        // Random position inside blob
                        const sparkleAngle = (s / sparkleCount) * Math.PI * 2 + time * 0.3;
                        const sparkleRadius = Math.random() * baseRadius * 0.8;
                        const sparkleX = cx + Math.cos(sparkleAngle) * sparkleRadius;
                        const sparkleY = cy + Math.sin(sparkleAngle) * sparkleRadius;

                        // Twinkling effect
                        const twinkle = Math.sin(time * 5 + s * 2.1) * 0.5 + 0.5;
                        const sparkleSize = 1 + twinkle * 2;
                        const sparkleOpacity = 0.3 + twinkle * 0.7;

                        // Draw sparkle with neon glow
                        ctx.beginPath();
                        ctx.arc(sparkleX, sparkleY, sparkleSize, 0, Math.PI * 2);
                        ctx.fillStyle = `rgba(255, 255, 255, ${sparkleOpacity})`;
                        ctx.shadowColor = settings.waveColor;
                        ctx.shadowBlur = 8;
                        ctx.fill();
                        ctx.shadowBlur = 0;
                    }
                }
            }
        }

        // 3. Foreground image with custom dimensions and position
        if (fgImageRef.current) {
            const img = fgImageRef.current;
            const dw = settings.fgWidth;
            const dh = settings.fgHeight;
            const dx = (canvas.width * settings.fgPosX / 100) - dw / 2;
            const dy = (canvas.height * settings.fgPosY / 100) - dh / 2;

            ctx.globalAlpha = settings.fgOpacity;
            ctx.drawImage(img, dx, dy, dw, dh);
            ctx.globalAlpha = 1;
        }

        requestRef.current = requestAnimationFrame(draw);
    }, [settings, visualizationMode]);

    // Animation loop
    useEffect(() => {
        log("RENDER", "Starting animation loop");
        requestRef.current = requestAnimationFrame(draw);
        return () => {
            if (requestRef.current) cancelAnimationFrame(requestRef.current);
        };
    }, [draw]);

    return (
        <div className="flex h-screen w-full bg-black text-white overflow-hidden">
            {/* Editor Panel */}
            <div className="w-80 min-w-80 h-full bg-zinc-900 border-r border-zinc-700 overflow-y-auto p-5 flex flex-col gap-5">
                <h1 className="text-xl font-bold tracking-tight">Audio Visualizer</h1>

                {/* Audio Section */}
                <section className="flex flex-col gap-3">
                    <h2 className="text-sm font-semibold text-zinc-400 uppercase tracking-wider">Audio</h2>
                    <input
                        type="file"
                        accept="audio/*"
                        onChange={handleAudioUpload}
                        className="text-sm file:mr-2 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-zinc-700 file:text-white hover:file:bg-zinc-600 file:cursor-pointer cursor-pointer"
                    />
                    <button
                        onClick={togglePlay}
                        disabled={!audioSrc}
                        className="py-2 px-4 bg-white text-black font-bold rounded-lg hover:bg-gray-200 disabled:opacity-40 disabled:cursor-not-allowed transition"
                    >
                        {isPlaying ? "⏸ Pause" : "▶ Play"}
                    </button>
                </section>

                {/* Wave Controls */}
                <section className="flex flex-col gap-2">
                    <h2 className="text-sm font-semibold text-zinc-400 uppercase tracking-wider">Visualization</h2>

                    {/* Mode Toggle */}
                    <div className="flex gap-2">
                        <button
                            onClick={() => setVisualizationMode("wave")}
                            className={`flex-1 py-2 px-3 rounded-lg font-medium text-sm transition ${visualizationMode === "wave"
                                ? "bg-white text-black"
                                : "bg-zinc-700 text-zinc-300 hover:bg-zinc-600"
                                }`}
                        >
                            Wave
                        </button>
                        <button
                            onClick={() => setVisualizationMode("bars")}
                            className={`flex-1 py-2 px-3 rounded-lg font-medium text-sm transition ${visualizationMode === "bars"
                                ? "bg-white text-black"
                                : "bg-zinc-700 text-zinc-300 hover:bg-zinc-600"
                                }`}
                        >
                            Bars
                        </button>
                    </div>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Color</span>
                        <input type="color" value={settings.waveColor} onChange={(e) => updateSetting("waveColor", e.target.value)} className="w-full h-8 rounded cursor-pointer" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Thickness: {settings.waveThickness}px</span>
                        <input type="range" min="1" max="10" step="0.5" value={settings.waveThickness} onChange={(e) => updateSetting("waveThickness", parseFloat(e.target.value))} className="w-full accent-white" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Radius: {settings.waveRadius}px</span>
                        <input type="range" min="50" max="300" value={settings.waveRadius} onChange={(e) => updateSetting("waveRadius", parseInt(e.target.value))} className="w-full accent-white" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Sensitivity: {settings.waveSensitivity.toFixed(1)}x</span>
                        <input type="range" min="0.2" max="3" step="0.1" value={settings.waveSensitivity} onChange={(e) => updateSetting("waveSensitivity", parseFloat(e.target.value))} className="w-full accent-white" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Smoothness: {(settings.waveSmoothness * 100).toFixed(0)}%</span>
                        <input type="range" min="0" max="0.98" step="0.02" value={settings.waveSmoothness} onChange={(e) => updateSetting("waveSmoothness", parseFloat(e.target.value))} className="w-full accent-white" />
                    </label>
                </section>

                {/* Background Controls */}
                <section className="flex flex-col gap-2">
                    <h2 className="text-sm font-semibold text-zinc-400 uppercase tracking-wider">Background</h2>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Color</span>
                        <input type="color" value={settings.bgColor} onChange={(e) => updateSetting("bgColor", e.target.value)} className="w-full h-8 rounded cursor-pointer" />
                    </label>

                    <div className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Image</span>
                        <input type="file" accept="image/*" onChange={(e) => handleImageUpload(e, "background")} className="text-xs file:mr-2 file:py-1 file:px-2 file:rounded file:border-0 file:bg-zinc-700 file:text-white hover:file:bg-zinc-600 file:cursor-pointer cursor-pointer" />
                        {backgroundImage && <button onClick={() => clearImage("background")} className="text-xs text-red-400 hover:text-red-300 text-left">✕ Clear</button>}
                    </div>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Width: {settings.bgWidth}%</span>
                        <input type="range" min="10" max="200" value={settings.bgWidth} onChange={(e) => updateSetting("bgWidth", parseInt(e.target.value))} className="w-full accent-white" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Height: {settings.bgHeight}%</span>
                        <input type="range" min="10" max="200" value={settings.bgHeight} onChange={(e) => updateSetting("bgHeight", parseInt(e.target.value))} className="w-full accent-white" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Position X: {settings.bgPosX}%</span>
                        <input type="range" min="0" max="100" value={settings.bgPosX} onChange={(e) => updateSetting("bgPosX", parseInt(e.target.value))} className="w-full accent-white" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Position Y: {settings.bgPosY}%</span>
                        <input type="range" min="0" max="100" value={settings.bgPosY} onChange={(e) => updateSetting("bgPosY", parseInt(e.target.value))} className="w-full accent-white" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Dimming: {(settings.bgDimming * 100).toFixed(0)}%</span>
                        <input type="range" min="0" max="0.9" step="0.1" value={settings.bgDimming} onChange={(e) => updateSetting("bgDimming", parseFloat(e.target.value))} className="w-full accent-white" />
                    </label>
                </section>

                {/* Foreground Controls */}
                <section className="flex flex-col gap-2">
                    <h2 className="text-sm font-semibold text-zinc-400 uppercase tracking-wider">Foreground</h2>

                    <div className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Logo/Art</span>
                        <input type="file" accept="image/*" onChange={(e) => handleImageUpload(e, "foreground")} className="text-xs file:mr-2 file:py-1 file:px-2 file:rounded file:border-0 file:bg-zinc-700 file:text-white hover:file:bg-zinc-600 file:cursor-pointer cursor-pointer" />
                        {foregroundImage && <button onClick={() => clearImage("foreground")} className="text-xs text-red-400 hover:text-red-300 text-left">✕ Clear</button>}
                    </div>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Width: {settings.fgWidth}px</span>
                        <input type="range" min="50" max="800" value={settings.fgWidth} onChange={(e) => updateSetting("fgWidth", parseInt(e.target.value))} className="w-full accent-white" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Height: {settings.fgHeight}px</span>
                        <input type="range" min="50" max="800" value={settings.fgHeight} onChange={(e) => updateSetting("fgHeight", parseInt(e.target.value))} className="w-full accent-white" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Position X: {settings.fgPosX}%</span>
                        <input type="range" min="0" max="100" value={settings.fgPosX} onChange={(e) => updateSetting("fgPosX", parseInt(e.target.value))} className="w-full accent-white" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Position Y: {settings.fgPosY}%</span>
                        <input type="range" min="0" max="100" value={settings.fgPosY} onChange={(e) => updateSetting("fgPosY", parseInt(e.target.value))} className="w-full accent-white" />
                    </label>

                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-zinc-500">Opacity: {(settings.fgOpacity * 100).toFixed(0)}%</span>
                        <input type="range" min="0" max="1" step="0.05" value={settings.fgOpacity} onChange={(e) => updateSetting("fgOpacity", parseFloat(e.target.value))} className="w-full accent-white" />
                    </label>
                </section>

                {/* Reset */}
                <button
                    onClick={resetSettings}
                    className="py-2 px-4 border border-zinc-600 text-zinc-400 rounded-lg hover:border-zinc-500 hover:text-white transition"
                >
                    Reset to Defaults
                </button>

                {/* Status */}
                <div className="text-xs text-zinc-600 pb-4">
                    <p>Audio: {audioSrc ? "✓" : "—"} | Context: {isAudioInitialized ? "✓" : "—"}</p>
                    <p>BG: {backgroundImage ? "✓" : "—"} | FG: {foregroundImage ? "✓" : "—"}</p>
                </div>
            </div>

            {/* Canvas Area */}
            <div className="flex-1 relative">
                <canvas ref={canvasRef} className="absolute top-0 left-0 w-full h-full" />
            </div>

            {/* Hidden Audio Element */}
            <audio
                ref={audioRef}
                src={audioSrc || undefined}
                onEnded={() => {
                    log("PLAYBACK", "Audio ended");
                    setIsPlaying(false);
                }}
                crossOrigin="anonymous"
            />
        </div>
    );
};

export default Visualizer;
