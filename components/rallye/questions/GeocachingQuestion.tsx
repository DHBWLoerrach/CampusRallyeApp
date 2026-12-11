import React, {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  KeyboardAvoidingView,
  Linking,
  Platform,
  StyleSheet,
  View,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import Svg, { Path, Rect, Ellipse } from 'react-native-svg';
import * as Location from 'expo-location';
import { DeviceMotion } from 'expo-sensors';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useSelector } from '@legendapp/state/react';
import { QuestionProps, AnswerRow } from '@/types/rallye';
import { store$ } from '@/services/storage/Store';
import { submitAnswerAndAdvance } from '@/services/storage/answerSubmission';
import { haversineDistance, bearing, formatDistance } from '@/utils/geo';
import { globalStyles } from '@/utils/GlobalStyles';
import { useAppStyles } from '@/utils/AppStyles';
import { useLanguage } from '@/utils/LanguageContext';
import { useKeyboard } from '@/utils/useKeyboard';
import { confirmAnswer } from '@/utils/ConfirmAlert';
import { getAnswerKeyForQuestion } from '@/utils/answerRows';
import Colors from '@/utils/Colors';
import { Logger } from '@/utils/Logger';
import ThemedView from '@/components/themed/ThemedView';
import ThemedText from '@/components/themed/ThemedText';
import ThemedTextInput from '@/components/themed/ThemedTextInput';
import ThemedScrollView from '@/components/themed/ThemedScrollView';
import UIButton from '@/components/ui/UIButton';
import Hint from '@/components/ui/Hint';
import InfoBox from '@/components/ui/InfoBox';
import VStack from '@/components/ui/VStack';
import { useAnswerSubmission } from './useAnswerSubmission';
import CameraPermissionPrompt from './CameraPermissionPrompt';

// three.js is only needed for the navigation arrow. Load it lazily so it is not
// evaluated for rallyes (or phases) that never show the 3D compass.
const Compass3DArrow = lazy(() => import('./Compass3DArrow'));

// -- Constants ---------------------------------------------------------------

/** Minimum compass accuracy (0–3) to consider heading reliable. */
const MIN_HEADING_ACCURACY = 1;

/** Seconds before calibration is auto-skipped. */
const CALIBRATION_TIMEOUT_S = 8;

/** Normalize an angle to 0..360 range. */
const normalizeDeg = (deg: number): number => ((deg % 360) + 360) % 360;

// -- Types -------------------------------------------------------------------

type Phase = 'navigating' | 'answering';

type TrackingStart = 'started' | 'denied' | 'blocked' | 'skipped';

// -- Component ---------------------------------------------------------------

export default function GeocachingQuestion({ question }: QuestionProps) {
  const { t } = useLanguage();
  const s = useAppStyles();
  const { keyboardHeight, keyboardVisible } = useKeyboard();
  const { surrender } = useAnswerSubmission(question);
  const team = store$.team.get();
  const answers = useSelector(() => store$.answers.get() as AnswerRow[]);

  // Phase: navigate first, then answer after arrival
  const [phase, setPhase] = useState<Phase>('navigating');
  const [isBackgrounded, setIsBackgrounded] = useState(
    () => AppState.currentState === 'background'
  );

  // Location state
  const [distance, setDistance] = useState<number | null>(null);
  // null until the first heading reading arrives. Android only emits heading
  // events when the azimuth changes, so a device held still may never report
  // one; treat that as "no evidence of a bad compass" instead of accuracy 0.
  const [headingAccuracy, setHeadingAccuracy] = useState<number | null>(null);
  const [locationDenied, setLocationDenied] = useState(false);
  // False once the OS no longer shows the location permission dialog
  const [locationCanAskAgain, setLocationCanAskAgain] = useState(true);
  const [calibrationSkipped, setCalibrationSkipped] = useState(false);
  const showCalibration =
    headingAccuracy !== null &&
    headingAccuracy < MIN_HEADING_ACCURACY &&
    !calibrationSkipped;

  // Answer state (for text input mode)
  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // QR state (for QR input mode)
  const [scanMode, setScanMode] = useState(false);
  const [cameraPermission, requestCameraPermission, getCameraPermission] =
    useCameraPermissions();
  const processingRef = useRef(false);

  // Mutable ref for the 3D arrow angle — written by sensor callbacks, read by Canvas
  const angleRef = useRef(0);
  // Tilt refs — written by DeviceMotion, read by 3D camera
  const tiltXRef = useRef(0);
  const tiltYRef = useRef(0);

  // Animated figure-8 illustration values
  const fig8X = useSharedValue(0);
  const fig8Y = useSharedValue(0);
  const fig8Rotate = useSharedValue(0);

  // Refs for subscriptions
  const positionSubRef = useRef<Location.LocationSubscription | null>(null);
  const headingSubRef = useRef<Location.LocationSubscription | null>(null);
  const deviceMotionSubRef = useRef<{ remove: () => void } | null>(null);
  const trackingSessionRef = useRef(0);
  const requestingPermissionRef = useRef(false);
  const resumeFromBackgroundRef = useRef(false);
  const lastPositionRef = useRef<{
    latitude: number;
    longitude: number;
  } | null>(null);
  // On Android, DeviceMotion.alpha is more reliable for compass heading
  const deviceMotionHeadingRef = useRef<number | null>(null);
  // Delta accumulator to prevent 360° animation jumps (Reanimated issue #4353)
  const prevRotationRef = useRef(0);
  const rotationDeltaRef = useRef(0);

  // Target coordinates from question
  const targetLat = question.target_latitude;
  const targetLon = question.target_longitude;
  const radius = question.proximity_radius ?? 10;
  const inputType = question.input_type ?? 'text';

  // Correct answer key (for text or QR verification)
  const correctText = getAnswerKeyForQuestion(answers, question.id);
  const answerKeyReady = correctText.length > 0;

  // Validate that question has coordinates
  const hasCoordinates =
    targetLat != null &&
    targetLon != null &&
    !isNaN(targetLat) &&
    !isNaN(targetLon);

  useEffect(() => {
    Logger.debug(
      'Geocaching',
      `Init — target=(${targetLat}, ${targetLon}), radius=${radius}, inputType=${inputType}, hasCoords=${hasCoordinates}`
    );
  }, [targetLat, targetLon, radius, inputType, hasCoordinates]);

  // -- Shared rotation updater (used by both iOS heading and Android DeviceMotion) --

  const updateArrowRotation = useCallback(
    (compassHeading: number) => {
      if (targetLat == null || targetLon == null) return;
      const pos = lastPositionRef.current;
      if (!pos) {
        Logger.warn(
          'Geocaching',
          'No position cached yet — cannot compute bearing'
        );
        return;
      }

      const targetBearing = bearing(
        pos.latitude,
        pos.longitude,
        targetLat,
        targetLon
      );

      // Normalize to -180..180
      let rotation = normalizeDeg(targetBearing - compassHeading);
      if (rotation > 180) rotation -= 360;

      // Delta accumulator: prevent 360° animation jumps when crossing -180/180 boundary
      const diff = rotation - prevRotationRef.current;
      if (diff > 180) rotationDeltaRef.current -= 360;
      else if (diff < -180) rotationDeltaRef.current += 360;
      prevRotationRef.current = rotation;

      const continuousRotation = rotation + rotationDeltaRef.current;
      angleRef.current = continuousRotation;
    },
    [targetLat, targetLon]
  );

  // -- Location tracking ------------------------------------------------------

  const stopTracking = useCallback(() => {
    positionSubRef.current?.remove();
    headingSubRef.current?.remove();
    deviceMotionSubRef.current?.remove();
    positionSubRef.current = null;
    headingSubRef.current = null;
    deviceMotionSubRef.current = null;
    lastPositionRef.current = null;
  }, []);

  const startTracking = useCallback(
    async ({
      requestPermission = true,
      mayShowUserSettingsDialog = true,
    }: {
      requestPermission?: boolean;
      mayShowUserSettingsDialog?: boolean;
    } = {}): Promise<TrackingStart> => {
      if (!hasCoordinates) return 'skipped';
      const sessionId = trackingSessionRef.current + 1;
      trackingSessionRef.current = sessionId;
      const isStale = () => trackingSessionRef.current !== sessionId;
      stopTracking();

      let status: Location.PermissionStatus;
      let canAskAgain: boolean;
      if (requestPermission) {
        requestingPermissionRef.current = true;
        try {
          ({ status, canAskAgain } =
            await Location.requestForegroundPermissionsAsync());
        } finally {
          requestingPermissionRef.current = false;
        }
      } else {
        ({ status, canAskAgain } =
          await Location.getForegroundPermissionsAsync());
      }
      if (isStale()) return 'skipped';
      Logger.debug('Geocaching', `Location permission status: ${status}`);
      if (status !== 'granted') {
        Logger.warn('Geocaching', 'Location permission denied');
        setLocationCanAskAgain(canAskAgain);
        setLocationDenied(true);
        return canAskAgain ? 'denied' : 'blocked';
      }
      setLocationCanAskAgain(true);

      // If the app remained backgrounded after the permission prompt closed,
      // wait until it becomes active again before starting sensors.
      if (AppState.currentState === 'background') {
        resumeFromBackgroundRef.current = true;
        setHeadingAccuracy(null);
        setDistance(null);
        setIsBackgrounded(true);
        return 'skipped';
      }

      // Seed initial position immediately so heading callback can compute bearing
      try {
        const initialPos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
          mayShowUserSettingsDialog,
        });
        if (isStale()) return 'skipped';
        lastPositionRef.current = {
          latitude: initialPos.coords.latitude,
          longitude: initialPos.coords.longitude,
        };
        Logger.debug(
          'Geocaching',
          `Initial position seeded — lat=${initialPos.coords.latitude.toFixed(6)}, lon=${initialPos.coords.longitude.toFixed(6)}`
        );
      } catch (e) {
        Logger.warn('Geocaching', 'Could not seed initial position', e);
      }
      if (isStale()) return 'skipped';

      // Watch position
      const positionSub = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.BestForNavigation,
          distanceInterval: 1,
          timeInterval: 1_000,
          mayShowUserSettingsDialog,
        },
        (loc) => {
          if (isStale()) return;
          // Store position for bearing calculations in heading callback
          lastPositionRef.current = {
            latitude: loc.coords.latitude,
            longitude: loc.coords.longitude,
          };

          if (targetLat == null || targetLon == null) return;
          const dist = haversineDistance(
            loc.coords.latitude,
            loc.coords.longitude,
            targetLat,
            targetLon
          );
          setDistance(dist);

          // Check proximity
          if (dist <= radius) {
            Logger.info(
              'Geocaching',
              `Arrived! dist=${dist.toFixed(1)}m <= radius=${radius}m → switching to answering phase`
            );
            setPhase('answering');
          }
        }
      );
      if (isStale()) {
        positionSub.remove();
        return 'skipped';
      }
      positionSubRef.current = positionSub;

      // Watch heading (compass)
      // On iOS: watchHeadingAsync is reliable → compute rotation here
      // On Android: only used for accuracy state; rotation computed in DeviceMotion listener
      const headingSub = await Location.watchHeadingAsync((heading) => {
        if (isStale()) return;
        setHeadingAccuracy(heading.accuracy);

        // On Android: skip rotation computation here — done in DeviceMotion listener
        if (Platform.OS === 'android') {
          return;
        }

        // iOS: use trueHeading, fall back to magHeading
        const compassHeading =
          heading.trueHeading >= 0 ? heading.trueHeading : heading.magHeading;
        updateArrowRotation(compassHeading);
      });
      if (isStale()) {
        headingSub.remove();
        return 'skipped';
      }
      headingSubRef.current = headingSub;

      // Watch device motion for tilt compensation + Android heading+rotation
      DeviceMotion.setUpdateInterval(50); // 20 fps
      const deviceMotionSub = DeviceMotion.addListener(({ rotation: rot }) => {
        if (isStale()) return;
        if (!rot) return;

        // On Android: derive compass heading from alpha and compute rotation HERE
        // (watchHeadingAsync is unreliable on many Android devices)
        if (Platform.OS === 'android') {
          const heading = normalizeDeg(360 - (rot.alpha * 180) / Math.PI);
          deviceMotionHeadingRef.current = heading;
          updateArrowRotation(heading);
        }

        // Feed device tilt into the 3D camera for perspective compensation
        tiltXRef.current = (rot.beta * 180) / Math.PI;
        tiltYRef.current = (rot.gamma * 180) / Math.PI;
      });
      if (isStale()) {
        deviceMotionSub.remove();
        return 'skipped';
      }
      deviceMotionSubRef.current = deviceMotionSub;
      return 'started';
    },
    [
      hasCoordinates,
      radius,
      stopTracking,
      targetLat,
      targetLon,
      updateArrowRotation,
    ]
  );

  // Pause sensors and the 3D WebGL canvas while the app is backgrounded.
  useEffect(() => {
    if (phase !== 'navigating' || locationDenied) {
      resumeFromBackgroundRef.current = false;
      setIsBackgrounded(false);
      return;
    }

    setIsBackgrounded(AppState.currentState === 'background');
    const subscription = AppState.addEventListener('change', (nextState) => {
      // Android reports 'background' while a system permission dialog is shown;
      // ignore it so the in-flight permission result is not discarded.
      if (nextState === 'background' && requestingPermissionRef.current) {
        return;
      }

      const backgrounded = nextState === 'background';
      if (backgrounded) {
        resumeFromBackgroundRef.current = true;
        setHeadingAccuracy(null);
        setDistance(null);
      }
      setIsBackgrounded(backgrounded);
    });
    return () => subscription.remove();
  }, [phase, locationDenied]);

  useEffect(() => {
    if (phase === 'navigating' && !isBackgrounded) {
      const isResume = resumeFromBackgroundRef.current;
      resumeFromBackgroundRef.current = false;
      void startTracking({
        requestPermission: !isResume,
        mayShowUserSettingsDialog: !isResume,
      });
    }

    return () => {
      trackingSessionRef.current += 1;
      stopTracking();
    };
  }, [phase, isBackgrounded, startTracking, stopTracking]);

  // Location access may have been granted in the system settings meanwhile
  useEffect(() => {
    if (!locationDenied) return;
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return;
      void Location.getForegroundPermissionsAsync().then(({ granted }) => {
        if (!granted) return;
        setLocationDenied(false);
        void startTracking({
          requestPermission: false,
          mayShowUserSettingsDialog: false,
        });
      });
    });
    return () => subscription.remove();
  }, [locationDenied, startTracking]);

  // Auto-skip calibration after timeout
  useEffect(() => {
    if (!showCalibration) return;

    const timer = setTimeout(() => {
      Logger.info(
        'Geocaching',
        `Calibration auto-skipped after ${CALIBRATION_TIMEOUT_S}s (accuracy was ${headingAccuracy})`
      );
      setCalibrationSkipped(true);
    }, CALIBRATION_TIMEOUT_S * 1_000);

    return () => clearTimeout(timer);
  }, [headingAccuracy, showCalibration]);

  // Animate figure-8 path for calibration illustration
  useEffect(() => {
    if (!showCalibration) return;

    // Horizontal: smooth oscillation
    fig8X.value = withRepeat(
      withSequence(
        withTiming(30, { duration: 800, easing: Easing.inOut(Easing.sin) }),
        withTiming(-30, { duration: 800, easing: Easing.inOut(Easing.sin) }),
        withTiming(30, { duration: 800, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: 400, easing: Easing.inOut(Easing.sin) })
      ),
      -1,
      false
    );
    // Vertical: figure-8 cross pattern
    fig8Y.value = withRepeat(
      withSequence(
        withTiming(-20, { duration: 400, easing: Easing.inOut(Easing.sin) }),
        withTiming(20, { duration: 800, easing: Easing.inOut(Easing.sin) }),
        withTiming(-20, { duration: 800, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: 400, easing: Easing.inOut(Easing.sin) })
      ),
      -1,
      false
    );
    // Gentle tilt rotation
    fig8Rotate.value = withRepeat(
      withSequence(
        withTiming(15, { duration: 800, easing: Easing.inOut(Easing.sin) }),
        withTiming(-15, { duration: 800, easing: Easing.inOut(Easing.sin) }),
        withTiming(15, { duration: 800, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: 400, easing: Easing.inOut(Easing.sin) })
      ),
      -1,
      false
    );
  }, [fig8Rotate, fig8X, fig8Y, showCalibration]);

  const fig8Style = useAnimatedStyle(() => ({
    transform: [
      { translateX: fig8X.value },
      { translateY: fig8Y.value },
      { rotateZ: `${fig8Rotate.value}deg` },
    ],
  }));

  // -- Answer submission (text) -----------------------------------------------

  const handleTextSubmit = async () => {
    if (submitting) return;

    const trimmed = answer.trim();
    Logger.debug(
      'Geocaching',
      `Text submit — answer="${trimmed}", answerKeyReady=${answerKeyReady}, correctText="${correctText}"`
    );
    if (!trimmed) {
      Alert.alert(t('common.errorTitle'), t('question.error.enterAnswer'));
      return;
    }
    if (!answerKeyReady) {
      Alert.alert(
        t('question.error.pleaseWaitTitle'),
        t('question.error.answerLoading')
      );
      return;
    }
    const confirmed = await confirmAnswer({ answer: trimmed, t });
    if (!confirmed) return;

    setSubmitting(true);
    const isCorrect = trimmed.toLowerCase() === correctText;
    Logger.info(
      'Geocaching',
      `Text answer evaluated — isCorrect=${isCorrect}, points=${isCorrect ? question.point_value : 0}`
    );
    try {
      await submitAnswerAndAdvance({
        teamId: team?.id ?? null,
        questionId: question.id,
        pointsAwarded: isCorrect ? question.point_value : 0,
        isCorrect,
        answerText: trimmed,
      });
      setAnswer('');
    } catch (e) {
      Logger.error('Geocaching', 'Error submitting answer', e);
      Alert.alert(t('common.errorTitle'), t('question.error.saveAnswer'));
    } finally {
      setSubmitting(false);
    }
  };

  // -- QR scan handler --------------------------------------------------------

  const handleQRCode = ({ data }: { data: string }) => {
    Logger.debug(
      'Geocaching',
      `QR scanned — data="${data}", answerKeyReady=${answerKeyReady}`
    );
    if (processingRef.current) return;
    if (!answerKeyReady) {
      Alert.alert(
        t('question.error.pleaseWaitTitle'),
        t('question.error.qrLoading')
      );
      return;
    }
    // Stays locked until this scan is fully handled; closing the camera alone
    // must not allow a rescan while the answer is still being saved.
    processingRef.current = true;
    setScanMode(false);

    if (correctText !== data.toLowerCase().trim()) {
      Logger.info('Geocaching', 'QR answer incorrect');
      Alert.alert(t('common.errorTitle'), t('question.qr.incorrect'), [
        {
          text: t('common.ok'),
          onPress: () => {
            processingRef.current = false;
          },
        },
      ]);
    } else {
      Logger.info('Geocaching', 'QR answer correct!');
      if (store$.isTourMode.get()) {
        void submitCorrectQRCode(data);
        return;
      }
      Alert.alert(t('common.ok'), t('question.qr.correctMessage'), [
        {
          text: t('common.next'),
          onPress: () => void submitCorrectQRCode(data),
        },
      ]);
    }
  };

  const submitCorrectQRCode = async (data: string) => {
    try {
      await submitAnswerAndAdvance({
        teamId: team?.id ?? null,
        questionId: question.id,
        pointsAwarded: question.point_value,
        isCorrect: true,
        answerText: data,
      });
    } catch (e) {
      Logger.error('Geocaching', 'Error submitting QR answer', e);
      Alert.alert(t('common.errorTitle'), t('question.error.saveAnswer'));
    } finally {
      processingRef.current = false;
    }
  };

  // -- Surrender handler ------------------------------------------------------

  const handleSurrender = async () => {
    Logger.info('Geocaching', 'Surrender initiated');
    await surrender();
  };

  const handleRetryLocation = async () => {
    // A stale canAskAgain=false can hide a dialog the OS would show again;
    // only open the settings when the new request is still blocked.
    const openSettingsIfBlocked = !locationCanAskAgain;
    setLocationDenied(false);
    const result = await startTracking();
    if (result === 'blocked' && openSettingsIfBlocked) {
      await Linking.openSettings();
    }
  };

  const handleMissingCoordinatesSkip = async () => {
    if (submitting) return;

    setSubmitting(true);
    try {
      await submitAnswerAndAdvance({
        teamId: team?.id ?? null,
        questionId: question.id,
        pointsAwarded: 0,
        isCorrect: false,
        showTourFeedback: false,
      });
    } catch (e) {
      Logger.error('Geocaching', 'Error submitting missing-coordinate skip', e);
      Alert.alert(t('common.errorTitle'), t('question.error.saveAnswer'));
    } finally {
      setSubmitting(false);
    }
  };

  // -- Render: missing coordinates --------------------------------------------

  if (!hasCoordinates) {
    return (
      <ThemedView variant="background" style={globalStyles.default.container}>
        <VStack style={{ width: '100%', alignItems: 'center' }} gap={2}>
          <InfoBox mb={0}>
            <ThemedText
              variant="title"
              style={[globalStyles.rallyeStatesStyles.infoTitle, s.text]}
            >
              {t('geocaching.error.noCoordinates')}
            </ThemedText>
          </InfoBox>
          <InfoBox mb={0}>
            <UIButton
              onPress={handleMissingCoordinatesSkip}
              loading={submitting}
              disabled={submitting}
            >
              {t('question.skip')}
            </UIButton>
          </InfoBox>
        </VStack>
      </ThemedView>
    );
  }

  // -- Render: location denied ------------------------------------------------

  if (locationDenied) {
    return (
      <ThemedView variant="background" style={globalStyles.default.container}>
        <VStack style={{ width: '100%', alignItems: 'center' }} gap={2}>
          <InfoBox mb={0}>
            <ThemedText
              variant="title"
              style={[globalStyles.rallyeStatesStyles.infoTitle, s.text]}
            >
              {locationCanAskAgain
                ? t('geocaching.error.locationDenied')
                : t('geocaching.error.locationDeniedInSettings')}
            </ThemedText>
          </InfoBox>
          <InfoBox mb={0}>
            <UIButton onPress={() => void handleRetryLocation()}>
              {locationCanAskAgain
                ? t('geocaching.retryPermission')
                : t('common.openSettings')}
            </UIButton>
          </InfoBox>
          <InfoBox mb={0}>
            <UIButton color={Colors.dhbwGray} onPress={handleSurrender}>
              {t('common.surrender')}
            </UIButton>
          </InfoBox>
        </VStack>
      </ThemedView>
    );
  }

  // -- Render: navigation phase -----------------------------------------------

  if (phase === 'navigating') {
    return (
      <ThemedScrollView
        variant="background"
        contentContainerStyle={globalStyles.default.refreshContainer}
      >
        <VStack
          style={[
            globalStyles.default.container,
            { alignItems: 'stretch', flex: 0, flexGrow: 0 },
          ]}
          gap={2}
        >
          {/* Question title — no maxHeight so long questions are not clipped */}
          <InfoBox mb={0} style={{ maxHeight: undefined }}>
            <ThemedText
              variant="title"
              style={[
                globalStyles.rallyeStatesStyles.infoTitle,
                s.text,
                { textAlign: 'left' },
              ]}
            >
              {question.question}
            </ThemedText>
            <ThemedText
              variant="body"
              style={[s.text, { textAlign: 'left', marginTop: 8 }]}
            >
              {inputType === 'qr'
                ? t('geocaching.instruction.qr')
                : t('geocaching.instruction.text')}
            </ThemedText>
          </InfoBox>

          {/* Arrow + distance — override maxHeight so calibration ∞ is not clipped */}
          <InfoBox mb={0} style={styles.arrowContainer} maxHeight={600}>
            {showCalibration ? (
              <View style={styles.calibrationOverlay}>
                {/* Figure-8 track behind the phone */}
                <View style={styles.fig8TrackContainer}>
                  <Svg width={120} height={80} viewBox="0 0 120 80">
                    <Path
                      d="M60,40 C60,15 95,15 95,40 C95,65 60,65 60,40 C60,15 25,15 25,40 C25,65 60,65 60,40 Z"
                      stroke="#CCCCCC"
                      strokeWidth="2.5"
                      strokeDasharray="6,4"
                      fill="none"
                    />
                  </Svg>
                  {/* Animated phone follows the figure-8 path */}
                  <Animated.View style={[styles.fig8PhoneAbsolute, fig8Style]}>
                    <Svg width={36} height={52} viewBox="0 0 36 52">
                      <Rect
                        x="2"
                        y="2"
                        width="32"
                        height="48"
                        rx="6"
                        ry="6"
                        fill="#37474F"
                        stroke="#78909C"
                        strokeWidth="1.5"
                      />
                      <Rect
                        x="5"
                        y="8"
                        width="26"
                        height="32"
                        rx="2"
                        ry="2"
                        fill="#4FC3F7"
                      />
                      <Ellipse cx="18" cy="46" rx="3" ry="3" fill="#546E7A" />
                    </Svg>
                  </Animated.View>
                </View>
                <ThemedText
                  variant="body"
                  style={[s.text, { textAlign: 'center', marginTop: 16 }]}
                >
                  {t('geocaching.calibrate')}
                </ThemedText>
                <UIButton
                  color={Colors.dhbwGray}
                  onPress={() => {
                    Logger.info(
                      'Geocaching',
                      'User manually skipped calibration'
                    );
                    setCalibrationSkipped(true);
                  }}
                  style={{ marginTop: 16 }}
                >
                  {t('geocaching.skipCalibration')}
                </UIButton>
              </View>
            ) : isBackgrounded ? (
              <View style={{ width: 200, height: 200 }} />
            ) : (
              <Suspense
                fallback={
                  <View
                    style={{
                      width: 200,
                      height: 200,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <ActivityIndicator size="large" color={Colors.dhbwRed} />
                  </View>
                }
              >
                <Compass3DArrow
                  angleRef={angleRef}
                  tiltXRef={tiltXRef}
                  tiltYRef={tiltYRef}
                />
              </Suspense>
            )}

            {distance != null && (
              <ThemedText
                variant="metric"
                style={[s.text, styles.distanceText]}
              >
                {formatDistance(distance)}
              </ThemedText>
            )}
          </InfoBox>

          {/* Surrender */}
          <InfoBox mb={0}>
            <UIButton color={Colors.dhbwGray} onPress={handleSurrender}>
              {t('common.surrender')}
            </UIButton>
          </InfoBox>
        </VStack>
      </ThemedScrollView>
    );
  }

  // -- Render: answer phase (text input) --------------------------------------

  if (inputType === 'text') {
    return (
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <ThemedScrollView
          variant="background"
          keyboardShouldPersistTaps="always"
          keyboardDismissMode="interactive"
          automaticallyAdjustKeyboardInsets={false}
          contentInsetAdjustmentBehavior="never"
          bounces={Platform.OS === 'ios' ? false : undefined}
          scrollIndicatorInsets={{
            bottom:
              Platform.OS === 'ios' && keyboardVisible ? keyboardHeight : 0,
          }}
          contentContainerStyle={{ paddingBottom: keyboardHeight }}
        >
          <VStack
            style={[
              globalStyles.default.container,
              { alignItems: 'stretch', flex: 0, flexGrow: 0 },
            ]}
            gap={2}
          >
            <InfoBox mb={0}>
              <ThemedText style={[s.text, styles.arrivedBadge]}>
                ✓ {t('geocaching.arrived')}
              </ThemedText>
            </InfoBox>

            <InfoBox mb={0}>
              <ThemedText
                variant="title"
                style={[
                  globalStyles.rallyeStatesStyles.infoTitle,
                  s.text,
                  { textAlign: 'left' },
                ]}
              >
                {question.question}
              </ThemedText>
            </InfoBox>

            <InfoBox mb={0}>
              <ThemedTextInput
                style={[globalStyles.skillStyles.input]}
                value={answer}
                onChangeText={setAnswer}
                placeholder={t('question.placeholder.answer')}
                returnKeyType="send"
                blurOnSubmit
                onSubmitEditing={handleTextSubmit}
              />
            </InfoBox>

            <InfoBox mb={0}>
              <UIButton
                color={
                  answer.trim() && answerKeyReady
                    ? Colors.dhbwRed
                    : Colors.dhbwGray
                }
                disabled={!answer.trim() || !answerKeyReady || submitting}
                loading={submitting}
                onPress={handleTextSubmit}
              >
                {t('question.submit')}
              </UIButton>
            </InfoBox>
          </VStack>
        </ThemedScrollView>
        {question.hint ? <Hint hint={question.hint} /> : null}
      </KeyboardAvoidingView>
    );
  }

  // -- Render: answer phase (QR input) ----------------------------------------

  if (!cameraPermission) return <View />;

  if (!cameraPermission.granted) {
    return (
      <ThemedView variant="background" style={s.screen}>
        <CameraPermissionPrompt
          questionText={question.question}
          canAskAgain={cameraPermission.canAskAgain}
          onRequestPermission={requestCameraPermission}
          onRefreshPermission={getCameraPermission}
          onSurrender={handleSurrender}
        />
      </ThemedView>
    );
  }

  return (
    <ThemedView
      variant="background"
      style={[globalStyles.default.container, s.screen, { flex: 1 }]}
    >
      <VStack style={{ width: '100%' }} gap={2}>
        <InfoBox mb={0}>
          <ThemedText style={[s.text, styles.arrivedBadge]}>
            ✓ {t('geocaching.arrived')}
          </ThemedText>
        </InfoBox>

        <InfoBox mb={0}>
          <ThemedText
            variant="title"
            style={[globalStyles.rallyeStatesStyles.infoTitle, s.text]}
          >
            {question.question}
          </ThemedText>
        </InfoBox>

        {scanMode && (
          <InfoBox mb={0} style={globalStyles.qrCodeStyles.cameraBox}>
            <CameraView
              style={globalStyles.qrCodeStyles.camera}
              onBarcodeScanned={handleQRCode}
            />
          </InfoBox>
        )}

        <InfoBox mb={0}>
          <View style={globalStyles.qrCodeStyles.buttonRow}>
            <UIButton
              icon={scanMode ? 'circle-stop' : 'qrcode'}
              disabled={!answerKeyReady}
              onPress={() => setScanMode(!scanMode)}
            >
              {scanMode
                ? t('question.qr.hideCamera')
                : answerKeyReady
                  ? t('question.qr.scan')
                  : t('common.loading')}
            </UIButton>
            <UIButton color={Colors.dhbwGray} onPress={handleSurrender}>
              {t('common.surrender')}
            </UIButton>
          </View>
        </InfoBox>
      </VStack>
      {question.hint ? <Hint hint={question.hint} /> : null}
    </ThemedView>
  );
}

// -- Styles -------------------------------------------------------------------

const styles = StyleSheet.create({
  arrowContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 240,
    paddingVertical: 8,
  },
  distanceText: {
    marginTop: 16,
    textAlign: 'center',
  },
  calibrationOverlay: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    paddingBottom: 32,
  },
  fig8TrackContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 140,
    height: 100,
  },
  fig8PhoneAbsolute: {
    position: 'absolute',
  },
  arrivedBadge: {
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
    color: '#2E7D32',
  },
});
