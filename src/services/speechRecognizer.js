// SpeechRecognizer service

// Detect mobile browsers — continuous=true and instance reuse are unreliable on iOS Safari & Android Chrome
const isMobileBrowser = typeof window !== 'undefined' &&
  /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

// iOS Safari (including iPadOS desktop-mode Safari) requires user gestures and does not support ml-IN in SFSpeechRecognizer
const isIOSBrowser = typeof window !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

class SpeechRecognizer {
  constructor() {
    const SpeechRecognition = typeof window !== 'undefined' &&
      (window.SpeechRecognition || window.webkitSpeechRecognition);

    this.isSupported = !!SpeechRecognition;
    this.isMobile = isMobileBrowser;
    this.isIOS = isIOSBrowser;
    this.SpeechRecognitionClass = SpeechRecognition;
    this.recognition = null;
    this.isListening = false;
    this.isPausedForSpeech = false;
    this.isStarting = false;
    this.isSpeakingTTS = false;
    this.onResultCallback = null;
    this.onInterimCallback = null;
    this.onStateChangeCallback = null;
    this.onErrorCallback = null;
    this.onLanguageChangeCallback = null;
    this.restartTimeout = null;
    this.startTimeout = null;
    this.hasPermission = null;
    this.permissionRequestPromise = null;
    this.lastStartWasUserGesture = false;
    this.needsUserGesture = false;
    this.consecutiveNoSpeechCount = 0;
    this.consecutiveAutoFailures = 0;
    this.languageFallbackTried = false;

    // Sentence buffering & debouncing
    this.sentenceBuffer = '';
    this.lastInterimTranscript = '';
    this.alternativesBuffer = [];
    this.sentenceTimeout = null;
    this.SENTENCE_DEBOUNCE_MS = isMobileBrowser ? 350 : 650;

    // Deduplication cache to prevent repeated or duplicate triggers
    this.lastProcessedTranscript = '';
    this.lastProcessedTime = 0;
    this.DEDUP_WINDOW_MS = 2500;
    this.lastProcessedIndex = -1;

    // Configurable language: Default to Malayalam (ml-IN), except iOS Safari where ml-IN is unsupported
    this.lang = isIOSBrowser ? 'en-IN' : 'ml-IN';
    if (this.isSupported && !isMobileBrowser) {
      this.initRecognition();
    }
  }

  setLanguage(lang) {
    this.lang = lang;
    this.languageFallbackTried = false;
    if (this.recognition) {
      this.recognition.lang = lang;
    }
    if (this.onLanguageChangeCallback) {
      this.onLanguageChangeCallback(lang);
    }
  }

  getLanguage() {
    return this.lang;
  }

  /**
   * Request microphone permission cleanly during an initial user tap (e.g. Start Kiosk),
   * without starting & immediately aborting SpeechRecognition.
   */
  requestMicPermission() {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.resolve(true);
    }
    if (this.hasPermission === true) {
      return Promise.resolve(true);
    }
    if (this.permissionRequestPromise) {
      return this.permissionRequestPromise;
    }

    this.permissionRequestPromise = navigator.mediaDevices.getUserMedia({ audio: true })
      .then((stream) => {
        try {
          stream.getTracks().forEach(track => track.stop());
        } catch {
          // Safe ignore
        }
        this.hasPermission = true;
        return true;
      })
      .catch((err) => {
        if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
          this.hasPermission = false;
          if (this.onErrorCallback) {
            this.onErrorCallback('MICROPHONE_DENIED');
          }
          return false;
        }
        // Other errors (e.g. OverconstrainedError / busy device): let SpeechRecognition attempt directly
        return true;
      })
      .finally(() => {
        this.permissionRequestPromise = null;
      });

    return this.permissionRequestPromise;
  }

  detachRecognition(rec) {
    if (!rec) return;
    try {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      rec.abort();
    } catch {
      // Safe ignore
    }
  }

  initRecognition() {
    if (!this.isSupported) return null;

    try {
      if (this.recognition) {
        this.detachRecognition(this.recognition);
        this.recognition = null;
      }

      const instance = new this.SpeechRecognitionClass();
      this.recognition = instance;

      // Mobile: single-shot mode (continuous=true is unreliable on iOS Safari and Android Chrome)
      instance.continuous = isMobileBrowser ? false : true;
      // Enable interim results on both desktop and mobile for live feedback and Android missing-isFinal recovery
      instance.interimResults = true;
      instance.maxAlternatives = isMobileBrowser ? 3 : 5;
      instance.lang = this.lang;

      instance.onstart = () => {
        if (this.recognition !== instance) return;
        clearTimeout(this.startTimeout);
        this.isListening = true;
        this.isStarting = false;
        this.hasPermission = true;
        this.needsUserGesture = false;
        this.consecutiveAutoFailures = 0;
        if (!this.isPausedForSpeech && !this.isSpeakingTTS) {
          this.notifyStateChange('LISTENING');
        }
      };

      instance.onresult = (event) => {
        if (this.recognition !== instance) return;
        // Strict guard: Do not process ANY speech while AI is speaking TTS or paused
        if (this.isPausedForSpeech || this.isSpeakingTTS) {
          return;
        }

        this.consecutiveNoSpeechCount = 0;
        let interimTranscript = '';
        let finalizedSegments = [];

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const res = event.results[i];
          if (res.isFinal) {
            if (i > this.lastProcessedIndex) {
              const alts = [];
              for (let a = 0; a < res.length; a++) {
                if (res[a] && res[a].transcript) {
                  alts.push(res[a].transcript.trim());
                }
              }
              const transcriptText = (res[0] && res[0].transcript) ? res[0].transcript.trim() : '';
              if (!transcriptText) continue;

              this.lastConfidence = res[0].confidence;
              finalizedSegments.push({
                text: transcriptText,
                confidence: res[0].confidence,
                alternatives: alts,
                index: i
              });

              // Debug console logging
              console.log('[SpeechRecognizer]', {
                'raw STT transcript': transcriptText,
                'final transcript': transcriptText,
                'STT alternatives': alts,
                'confidence': res[0].confidence,
                'normalized transcript': transcriptText.toLowerCase(),
                'recognition language being used': this.lang
              });
            }
          } else if (res[0] && res[0].transcript) {
            interimTranscript += res[0].transcript;
          }
        }

        // Notify interim callback if present (for visual caption/hint and Android onend fallback)
        const trimmedInterim = interimTranscript.trim();
        if (trimmedInterim) {
          this.lastInterimTranscript = trimmedInterim;
          if (this.onInterimCallback) {
            this.onInterimCallback(trimmedInterim);
          }
        }

        // Process final results
        if (finalizedSegments.length > 0) {
          this.lastInterimTranscript = '';
          for (const seg of finalizedSegments) {
            this.lastProcessedIndex = Math.max(this.lastProcessedIndex, seg.index);
            if (this.sentenceBuffer) {
              this.sentenceBuffer += ' ' + seg.text;
            } else {
              this.sentenceBuffer = seg.text;
            }
            if (seg.alternatives && seg.alternatives.length > 0) {
              this.alternativesBuffer.push(...seg.alternatives);
            }
          }

          // Debounce complete sentence dispatch:
          // Wait briefly for customer to complete multi-clause utterance (e.g. "two pazham pori... and one tea")
          clearTimeout(this.sentenceTimeout);
          this.sentenceTimeout = setTimeout(() => {
            this.flushSentenceBuffer();
          }, this.SENTENCE_DEBOUNCE_MS);
        }
      };

      instance.onerror = (event) => {
        if (this.recognition !== instance) return;
        clearTimeout(this.startTimeout);
        this.isStarting = false;
        this.isListening = false;

        if (event.error === 'aborted') {
          // Expected when stopping or pausing for TTS
          return;
        }

        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          if (isMobileBrowser && !this.lastStartWasUserGesture) {
            // Mobile browser blocked automatic restart without user tap — don't lock out, ask user to tap mic
            this.needsUserGesture = true;
            this.notifyStateChange('IDLE');
            return;
          }
          this.hasPermission = false;
          this.notifyStateChange('IDLE');
          if (this.onErrorCallback) {
            this.onErrorCallback('MICROPHONE_DENIED');
          }
        } else if (event.error === 'language-not-supported') {
          // Fallback from ml-IN to en-IN automatically if device doesn't support Malayalam ASR
          if (this.lang !== 'en-IN' && !this.languageFallbackTried) {
            this.languageFallbackTried = true;
            this.lang = 'en-IN';
            console.warn('[SpeechRecognizer] ml-IN not supported on this device, falling back to en-IN');
            if (this.onLanguageChangeCallback) {
              this.onLanguageChangeCallback('en-IN');
            }
            clearTimeout(this.restartTimeout);
            this.restartTimeout = setTimeout(() => {
              this.start({ fromUserGesture: false });
            }, 250);
          } else {
            this.notifyStateChange('IDLE');
            if (this.onErrorCallback) {
              this.onErrorCallback(event.error);
            }
          }
        } else if (event.error === 'no-speech') {
          // Silence timeout: flush any pending finalized or interim buffer if present
          if (!this.sentenceBuffer && this.lastInterimTranscript) {
            this.sentenceBuffer = this.lastInterimTranscript;
            this.lastInterimTranscript = '';
          }
          if (this.sentenceBuffer) {
            this.flushSentenceBuffer();
          }
          this.consecutiveNoSpeechCount++;
          // Restart is handled cleanly by onend to avoid double-restart thrashing
        } else {
          console.warn('[SpeechRecognizer] Recognition error:', event.error);
          this.consecutiveAutoFailures++;
          if (this.consecutiveAutoFailures >= 2 || isMobileBrowser) {
            this.notifyStateChange('IDLE');
          }
          if (this.onErrorCallback) {
            this.onErrorCallback(event.error);
          }
        }
      };

      instance.onend = () => {
        if (this.recognition !== instance) return;
        clearTimeout(this.startTimeout);
        this.isListening = false;
        this.isStarting = false;

        // Android Chrome sometimes ends single-shot recognition with interim text only (never setting isFinal=true)
        if (!this.sentenceBuffer && this.lastInterimTranscript && !this.isSpeakingTTS && !this.isPausedForSpeech) {
          this.sentenceBuffer = this.lastInterimTranscript;
          this.lastInterimTranscript = '';
        }

        // If there's uncommitted speech in the buffer, flush it now
        if (this.sentenceBuffer && !this.isSpeakingTTS && !this.isPausedForSpeech) {
          this.flushSentenceBuffer();
        }

        // Do not restart while paused for TTS or permission denied
        if (this.isPausedForSpeech || this.isSpeakingTTS || this.hasPermission === false) {
          if (!this.isPausedForSpeech && !this.isSpeakingTTS) {
            this.notifyStateChange('IDLE');
          }
          return;
        }

        // iOS Safari requires an explicit tap for each recognition session
        if (isIOSBrowser || this.needsUserGesture) {
          this.notifyStateChange('IDLE');
          return;
        }

        // On Android Chrome, stop auto-restarting after repeated silence or errors so it cleanly invites a tap
        if (isMobileBrowser && (this.consecutiveNoSpeechCount >= 2 || this.consecutiveAutoFailures >= 2)) {
          this.notifyStateChange('IDLE');
          return;
        }

        // Auto-restart listening
        clearTimeout(this.restartTimeout);
        const delay = isMobileBrowser ? 350 : 250;
        this.restartTimeout = setTimeout(() => {
          this.start({ fromUserGesture: false });
        }, delay);
      };

      return instance;
    } catch (e) {
      console.error('[SpeechRecognizer] Failed to initialize speech recognition:', e);
      return null;
    }
  }

  /**
   * Dispatches the accumulated complete sentence after speech finishes
   */
  flushSentenceBuffer() {
    clearTimeout(this.sentenceTimeout);
    const completeSentence = (this.sentenceBuffer || '').trim();
    const alternatives = [...new Set(this.alternativesBuffer)];
    this.sentenceBuffer = '';
    this.lastInterimTranscript = '';
    this.alternativesBuffer = [];

    if (!completeSentence) return;

    // Guard: Do not process if AI is speaking TTS or paused
    if (this.isPausedForSpeech || this.isSpeakingTTS) return;

    // Deduplication check: Avoid re-processing identical utterance within window (exempting short confirmation words)
    const isShortReply = /^(?:അതെ|ശരി|ഇല്ല|വേണ്ട|വേണം|ചെയ്യാം|ചെയ്യട്ടെ|ഓക്കെ|ഓക്കേ|ഒക്കെ|yes|no|athe|shari|sari|illa|venda|venam|cheyyam|cheyyu|ok|okay)$/i.test(completeSentence.trim());
    const now = Date.now();
    const normalized = completeSentence.toLowerCase().replace(/\s+/g, ' ');
    if (
      !isShortReply &&
      normalized === this.lastProcessedTranscript &&
      now - this.lastProcessedTime < this.DEDUP_WINDOW_MS
    ) {
      return;
    }

    this.lastProcessedTranscript = normalized;
    this.lastProcessedTime = now;

    this.notifyStateChange('PROCESSING');

    // Debug console logging
    console.log('[SpeechRecognizer Final Sentence]', {
      'raw STT transcript': completeSentence,
      'final transcript': completeSentence,
      'STT alternatives': alternatives,
      'confidence': this.lastConfidence || 1.0,
      'normalized transcript': completeSentence.toLowerCase(),
      'recognition language being used': this.lang
    });

    if (this.onResultCallback) {
      this.onResultCallback(completeSentence, alternatives, this.lastConfidence || 1.0);
    }
  }

  setCallbacks({ onResult, onInterim, onStateChange, onError, onLanguageChange }) {
    this.onResultCallback = onResult;
    this.onInterimCallback = onInterim;
    this.onStateChangeCallback = onStateChange;
    this.onErrorCallback = onError;
    this.onLanguageChangeCallback = onLanguageChange || null;
  }

  notifyStateChange(state) {
    if (this.onStateChangeCallback) {
      this.onStateChangeCallback(state);
    }
  }

  start({ fromUserGesture = false } = {}) {
    if (!this.isSupported) {
      this.notifyStateChange('UNSUPPORTED');
      if (this.onErrorCallback) this.onErrorCallback('NOT_SUPPORTED');
      return;
    }

    if (fromUserGesture) {
      this.isPausedForSpeech = false;
      this.isSpeakingTTS = false;
      this.needsUserGesture = false;
      this.consecutiveNoSpeechCount = 0;
      this.consecutiveAutoFailures = 0;
      if (this.hasPermission === false) {
        this.hasPermission = null;
      }
      clearTimeout(this.restartTimeout);
      clearTimeout(this.startTimeout);
      clearTimeout(this.sentenceTimeout);
    } else {
      if (this.needsUserGesture || this.hasPermission === false) {
        this.notifyStateChange('IDLE');
        return;
      }
      if (this.isListening || this.isStarting || this.isPausedForSpeech || this.isSpeakingTTS) {
        return;
      }
    }

    // On mobile (or when restarting from a user tap), always create a fresh SpeechRecognition instance
    // to avoid Android Chrome's stale-instance bug after abort()/onend
    if (isMobileBrowser || fromUserGesture || !this.recognition) {
      this.initRecognition();
    }

    if (!this.recognition) {
      this.notifyStateChange('IDLE');
      return;
    }

    try {
      this.lastStartWasUserGesture = fromUserGesture;
      this.isStarting = true;
      this.lastProcessedIndex = -1;
      this.sentenceBuffer = '';
      this.lastInterimTranscript = '';
      this.alternativesBuffer = [];
      this.recognition.lang = this.lang;

      // Watchdog: if onstart never fires (e.g. silently blocked on mobile), unlock isStarting & show IDLE
      clearTimeout(this.startTimeout);
      const watchdogMs = isMobileBrowser ? 2000 : 3000;
      const startedInstance = this.recognition;
      this.startTimeout = setTimeout(() => {
        if (this.recognition === startedInstance && this.isStarting && !this.isListening) {
          console.warn('[SpeechRecognizer] Start timed out without onstart — falling back to tap-to-speak');
          this.isStarting = false;
          this.detachRecognition(startedInstance);
          this.recognition = null;
          if (isMobileBrowser) {
            this.needsUserGesture = true;
          }
          this.notifyStateChange('IDLE');
        }
      }, watchdogMs);

      this.recognition.start();
    } catch (e) {
      clearTimeout(this.startTimeout);
      this.isStarting = false;
      if (e.name === 'InvalidStateError') {
        this.initRecognition();
        clearTimeout(this.restartTimeout);
        this.restartTimeout = setTimeout(() => {
          if (!this.isListening && !this.isPausedForSpeech && !this.isSpeakingTTS) {
            this.start({ fromUserGesture: false });
          }
        }, 300);
      } else {
        console.warn('[SpeechRecognizer] start failed:', e);
        if (isMobileBrowser && !fromUserGesture) {
          this.needsUserGesture = true;
        }
        this.notifyStateChange('IDLE');
      }
    }
  }

  /**
   * Pause listening while AI TTS speaks
   */
  pause() {
    this.isPausedForSpeech = true;
    this.isSpeakingTTS = true;
    clearTimeout(this.restartTimeout);
    clearTimeout(this.startTimeout);
    clearTimeout(this.sentenceTimeout);
    this.sentenceBuffer = '';
    this.lastInterimTranscript = '';

    if (this.recognition && (this.isListening || this.isStarting)) {
      if (isMobileBrowser) {
        this.detachRecognition(this.recognition);
        this.recognition = null;
      } else {
        try {
          this.recognition.abort();
        } catch {
          // Safe ignore
        }
      }
    }
    this.isListening = false;
    this.isStarting = false;
  }

  /**
   * Resume listening after AI TTS finishes and delay expires
   */
  resume() {
    this.isPausedForSpeech = false;
    this.isSpeakingTTS = false;
    this.sentenceBuffer = '';
    this.lastInterimTranscript = '';
    this.consecutiveNoSpeechCount = 0;
    clearTimeout(this.restartTimeout);

    if (!this.isSupported) {
      this.notifyStateChange('UNSUPPORTED');
      return;
    }

    // On iOS Safari (or if browser previously required a user gesture), prompt user to tap mic
    if (isIOSBrowser || this.needsUserGesture) {
      this.notifyStateChange('IDLE');
      return;
    }

    const startAfterDelay = () => {
      if (this.isPausedForSpeech || this.isSpeakingTTS) return;
      const delay = isMobileBrowser ? 350 : 200;
      this.restartTimeout = setTimeout(() => {
        this.start({ fromUserGesture: false });
      }, delay);
    };

    // Wait for initial mic permission dialog to settle before starting recognition
    if (this.permissionRequestPromise) {
      this.permissionRequestPromise.then(() => {
        startAfterDelay();
      });
    } else {
      startAfterDelay();
    }
  }

  stop() {
    this.isPausedForSpeech = false;
    this.isSpeakingTTS = false;
    this.sentenceBuffer = '';
    this.lastInterimTranscript = '';
    clearTimeout(this.restartTimeout);
    clearTimeout(this.startTimeout);
    clearTimeout(this.sentenceTimeout);

    if (this.recognition && (this.isListening || this.isStarting)) {
      if (isMobileBrowser) {
        this.detachRecognition(this.recognition);
        this.recognition = null;
      } else {
        try {
          this.recognition.abort();
        } catch {
          // Safe ignore
        }
      }
    }
    this.isListening = false;
    this.isStarting = false;
    this.notifyStateChange('IDLE');
  }

  /**
   * Testing / simulation helper
   */
  simulateInput(text, alternatives = [], bypassDedup = false) {
    if (!text || !text.trim()) return;
    const cleanText = text.trim();

    const isShortReply = /^(?:അതെ|ശരി|ഇല്ല|വേണ്ട|വേണം|ചെയ്യാം|ചെയ്യട്ടെ|ഓക്കെ|ഓക്കേ|ഒക്കെ|yes|no|athe|shari|sari|illa|venda|venam|cheyyam|cheyyu|ok|okay)$/i.test(cleanText);
    const now = Date.now();
    const normalized = cleanText.toLowerCase().replace(/\s+/g, ' ');
    if (
      !bypassDedup &&
      !isShortReply &&
      normalized === this.lastProcessedTranscript &&
      now - this.lastProcessedTime < this.DEDUP_WINDOW_MS
    ) {
      return;
    }

    this.lastProcessedTranscript = normalized;
    this.lastProcessedTime = now;

    // Debug console logging
    console.log('[SpeechRecognizer Simulated Input]', {
      'raw STT transcript': cleanText,
      'final transcript': cleanText,
      'STT alternatives': alternatives,
      'confidence': 1.0,
      'normalized transcript': cleanText.toLowerCase(),
      'recognition language being used': this.lang
    });

    if (this.onResultCallback) {
      this.notifyStateChange('PROCESSING');
      setTimeout(() => {
        this.onResultCallback(cleanText, alternatives, 1.0);
      }, 50);
    }
  }
}

export const speechRecognizer = new SpeechRecognizer();

if (typeof window !== 'undefined') {
  window.speechRecognizer = speechRecognizer;
}
