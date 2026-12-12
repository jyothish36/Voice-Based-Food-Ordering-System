import React, { useState } from 'react';
import { useOrder } from '../context/OrderContext';
import { speechRecognizer } from '../services/speechRecognizer';
import { Mic, MicOff, Volume2, Cpu, CheckCircle2, HelpCircle, Terminal } from 'lucide-react';

export default function VoiceAssistantBar() {
  const {
    voiceState,
    micPermissionDenied,
    recentVoiceHint,
    startListeningFromTap,
    speechLang,
    toggleSpeechLang,
    isSpeechSupported,
    voiceError,
    screen
  } = useOrder();
  const [showSimInput, setShowSimInput] = useState(false);
  const [manualText, setManualText] = useState('');

  const getIdleHint = () => {
    if (voiceError === 'network') return 'Network issue — tap mic to retry';
    if (voiceError === 'audio-capture') return 'Mic unavailable — tap mic to retry';
    if (screen === 'review') return 'Tap mic & say "Yes" to confirm';
    if (screen === 'checkout') return 'Tap mic & say "UPI", "Card", or "Cash"';
    if (screen === 'confirmation') return 'Tap mic & say "Start a new order"';
    return 'Tap the mic button & speak your order';
  };

  // Status mapping
  const getStatusDisplay = () => {
    if (!isSpeechSupported || voiceState === 'UNSUPPORTED') {
      return {
        icon: <MicOff className="state-icon" size={24} />,
        title: 'Voice Unavailable',
        description: 'Open in Chrome/Safari for voice, or tap terminal icon to type',
        statusClass: 'state-idle'
      };
    }

    switch (voiceState) {
      case 'LISTENING':
        return {
          icon: <Mic className="state-icon listening-pulse" size={24} />,
          title: 'Listening...',
          description: recentVoiceHint || 'Speak your order naturally (tap mic to pause)',
          statusClass: 'state-listening'
        };
      case 'PROCESSING':
        return {
          icon: <Cpu className="state-icon processing-spin" size={24} />,
          title: 'Understanding...',
          description: recentVoiceHint || 'Processing your voice command',
          statusClass: 'state-processing'
        };
      case 'SPEAKING':
        return {
          icon: <Volume2 className="state-icon speaking-bounce" size={24} />,
          title: 'Speaking...',
          description: 'Tap mic anytime to interrupt & speak',
          statusClass: 'state-speaking'
        };
      case 'WAITING_FOR_CONFIRMATION':
        return {
          icon: <HelpCircle className="state-icon waiting-pulse" size={24} />,
          title: 'Listening for Confirmation...',
          description: recentVoiceHint || 'Say "Yes" to confirm or "No" to change',
          statusClass: 'state-waiting'
        };
      case 'CHECKOUT':
        return {
          icon: <Mic className="state-icon listening-pulse" size={24} />,
          title: 'Listening for Payment...',
          description: recentVoiceHint || 'Say "UPI", "Card", or "Cash"',
          statusClass: 'state-checkout'
        };
      case 'COMPLETED':
        return {
          icon: <CheckCircle2 className="state-icon completed-glow" size={24} />,
          title: 'Order Confirmed',
          description: 'Tap mic & say "Start a new order" to order again',
          statusClass: 'state-completed'
        };
      case 'IDLE':
      default:
        return {
          icon: <Mic className="state-icon idle-icon" size={24} />,
          title: 'Tap Mic to Speak',
          description: getIdleHint(),
          statusClass: 'state-idle'
        };
    }
  };

  const status = getStatusDisplay();
  const isActivelyListening =
    voiceState === 'LISTENING' ||
    voiceState === 'WAITING_FOR_CONFIRMATION' ||
    voiceState === 'CHECKOUT';

  const handleSimSubmit = (e) => {
    e.preventDefault();
    if (manualText.trim()) {
      speechRecognizer.simulateInput(manualText.trim());
      setManualText('');
    }
  };

  const sampleCommands = screen === 'review'
    ? ['Yes', 'Confirm', 'No, change something']
    : screen === 'checkout'
    ? ['Pay with UPI', 'Card', 'Cash']
    : screen === 'confirmation'
    ? ['Start a new order']
    : [
        'I want two pazham pori',
        'Add one ulli vada',
        'Show drinks',
        'Give me two teas',
        'Remove the tea',
        "What's in my cart?",
        "That's all"
      ];

  return (
    <div className={`voice-assistant-bar ${status.statusClass}`}>
      <div className="voice-bar-main">
        {/* Interactive Mic Button (Tap-to-Speak on mobile & desktop) */}
        <button
          type="button"
          className="voice-mic-container"
          onClick={startListeningFromTap}
          aria-label={isActivelyListening ? 'Stop listening' : 'Tap to speak'}
          title={isActivelyListening ? 'Tap to pause microphone' : 'Tap to start speaking'}
        >
          <div className="voice-halo-ring"></div>
          {status.icon}
        </button>

        <div
          className="voice-info-col"
          onClick={isSpeechSupported && !isActivelyListening ? startListeningFromTap : undefined}
          style={isSpeechSupported && !isActivelyListening ? { cursor: 'pointer' } : undefined}
        >
          <div className="voice-status-title-row">
            <span className="voice-status-title">{status.title}</span>
            {micPermissionDenied && (
              <span className="voice-mic-warning">
                <MicOff size={14} /> Mic permission needed
              </span>
            )}
          </div>
          <span className={`voice-status-subtitle ${recentVoiceHint && isActivelyListening ? 'voice-heard-hint' : ''}`}>
            {status.description}
          </span>
        </div>

        {/* Animated Audio Equalizer / Waveform */}
        <div className={`voice-waveform ${isActivelyListening || voiceState === 'SPEAKING' ? 'active' : ''}`}>
          <span className="wave-bar bar-1"></span>
          <span className="wave-bar bar-2"></span>
          <span className="wave-bar bar-3"></span>
          <span className="wave-bar bar-4"></span>
          <span className="wave-bar bar-5"></span>
          <span className="wave-bar bar-6"></span>
          <span className="wave-bar bar-7"></span>
        </div>

        {/* Quick Voice Command Suggestion Chips */}
        <div className="voice-suggestions-row">
          <span className="suggestions-label">Try saying:</span>
          <div className="suggestions-scroll">
            {sampleCommands.map((cmd, idx) => (
              <button
                key={idx}
                type="button"
                className="voice-quick-chip"
                onClick={() => speechRecognizer.simulateInput(cmd)}
                title={`Click to simulate: "${cmd}"`}
              >
                "{cmd}"
              </button>
            ))}
          </div>
        </div>

        {/* Speech Language Toggle (ML / EN) */}
        {isSpeechSupported && (
          <button
            type="button"
            className="voice-lang-toggle"
            onClick={toggleSpeechLang}
            title={`Voice input language: ${speechLang === 'ml-IN' ? 'Malayalam (ml-IN)' : 'English/Manglish (en-IN)'} — tap to switch`}
            aria-label="Switch voice input language"
          >
            {speechLang === 'ml-IN' ? 'ML' : 'EN'}
          </button>
        )}

        {/* Dev / Silent Testing Toggle */}
        <button
          type="button"
          className="voice-sim-toggle"
          onClick={() => setShowSimInput(!showSimInput)}
          title="Manual voice testing input"
        >
          <Terminal size={16} />
        </button>
      </div>

      {/* Manual Speech Test Drawer */}
      {showSimInput && (
        <form onSubmit={handleSimSubmit} className="voice-sim-drawer">
          <input
            type="text"
            className="sim-input-field"
            placeholder='Type any voice phrase e.g. "I want two pazham pori" or "Show drinks"...'
            value={manualText}
            onChange={(e) => setManualText(e.target.value)}
          />
          <button type="submit" className="sim-submit-btn">
            Send Voice Input
          </button>
        </form>
      )}
    </div>
  );
}
