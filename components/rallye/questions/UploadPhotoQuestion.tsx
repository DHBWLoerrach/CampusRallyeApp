import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { File } from 'expo-file-system';
import { QuestionProps } from '@/types/rallye';
import {
  submitAnswerAndAdvance,
  submitPhotoAnswerAndAdvance,
} from '@/services/storage/answerSubmission';
import { store$ } from '@/services/storage/Store';
import Hint from '@/components/ui/Hint';
import UIButton from '@/components/ui/UIButton';
import Colors from '@/utils/Colors';
import { globalStyles } from '@/utils/GlobalStyles';
import { useLanguage } from '@/utils/LanguageContext';
import ThemedView from '@/components/themed/ThemedView';
import ThemedText from '@/components/themed/ThemedText';
import InfoBox from '@/components/ui/InfoBox';
import VStack from '@/components/ui/VStack';
import { useAppStyles } from '@/utils/AppStyles';
import { useSelector } from '@legendapp/state/react';
import { outbox$ } from '@/services/storage/offlineOutbox';
import { useAnswerSubmission } from './useAnswerSubmission';
import CameraPermissionPrompt from './CameraPermissionPrompt';

type Picture = { uri: string };

function deleteTemporaryPhoto(uri: string) {
  try {
    new File(uri).delete();
  } catch (error) {
    console.warn('Could not remove temporary camera photo:', error);
  }
}

type PhotoCameraProps = {
  cameraRef: React.RefObject<CameraView | null>;
  disabled: boolean;
  onSurrender: () => Promise<void>;
  onTakePicture: () => Promise<void>;
  question: QuestionProps['question'];
  s: ReturnType<typeof useAppStyles>;
  t: ReturnType<typeof useLanguage>['t'];
};

type ImagePreviewProps = {
  consented: boolean;
  onConsentToggle: () => void;
  onNewPhoto: () => void;
  onSubmit: () => Promise<void>;
  onSurrender: () => Promise<void>;
  picture: Picture;
  question: QuestionProps['question'];
  sending: boolean;
  showOfflineNotice: boolean;
  showConsent: boolean;
  s: ReturnType<typeof useAppStyles>;
  t: ReturnType<typeof useLanguage>['t'];
};

type QuestionLayoutProps = {
  children: React.ReactNode;
  hint: QuestionProps['question']['hint'];
  s: ReturnType<typeof useAppStyles>;
};

function QuestionLayout({ children, hint, s }: QuestionLayoutProps) {
  return (
    <ThemedView variant="background" style={s.screen}>
      <ScrollView
        testID="upload-photo-scroll"
        contentContainerStyle={globalStyles.default.refreshContainer}
      >
        {children}
      </ScrollView>
      {hint ? <Hint hint={hint} /> : null}
    </ThemedView>
  );
}

function PhotoCamera({
  cameraRef,
  disabled,
  onSurrender,
  onTakePicture,
  question,
  s,
  t,
}: PhotoCameraProps) {
  const [facing, setFacing] = useState<'back' | 'front'>('back');
  return (
    <QuestionLayout hint={question.hint} s={s}>
      <VStack
        style={[
          globalStyles.default.container,
          { alignItems: 'stretch', flex: 0, flexGrow: 0 },
        ]}
        gap={2}
      >
        <InfoBox mb={0}>
          <ThemedText
            variant="title"
            style={[globalStyles.rallyeStatesStyles.infoTitle, s.text]}
          >
            {question.question}
          </ThemedText>
        </InfoBox>
        <InfoBox mb={0} style={globalStyles.rallyeStatesStyles.infoCameraBox}>
          <CameraView
            ref={cameraRef}
            style={globalStyles.uploadStyles.camera}
            facing={facing}
          />
        </InfoBox>
        <InfoBox mb={0}>
          <View style={globalStyles.qrCodeStyles.buttonRow}>
            <UIButton icon="camera" disabled={disabled} onPress={onTakePicture}>
              {t('question.photo.take')}
            </UIButton>
            <UIButton
              icon="camera-rotate"
              color={Colors.dhbwGray}
              onPress={() =>
                setFacing((c) => (c === 'back' ? 'front' : 'back'))
              }
            >
              {t('question.photo.switch')}
            </UIButton>
            <UIButton
              color={Colors.dhbwGray}
              disabled={disabled}
              onPress={onSurrender}
            >
              {t('common.surrender')}
            </UIButton>
          </View>
        </InfoBox>
      </VStack>
    </QuestionLayout>
  );
}

function ImagePreview({
  consented,
  onConsentToggle,
  onNewPhoto,
  onSubmit,
  onSurrender,
  picture,
  question,
  sending,
  showOfflineNotice,
  showConsent,
  s,
  t,
}: ImagePreviewProps) {
  return (
    <QuestionLayout hint={question.hint} s={s}>
      <VStack
        style={[
          globalStyles.default.container,
          { alignItems: 'stretch', flex: 0, flexGrow: 0 },
        ]}
        gap={2}
      >
        <InfoBox mb={0}>
          <ThemedText
            variant="title"
            style={[globalStyles.rallyeStatesStyles.infoTitle, s.text]}
          >
            {question.question}
          </ThemedText>
        </InfoBox>
        <InfoBox mb={0} style={globalStyles.rallyeStatesStyles.infoCameraBox}>
          <Image
            source={{ uri: picture.uri }}
            style={globalStyles.uploadStyles.image}
            resizeMode="contain"
            resizeMethod="resize"
          />
        </InfoBox>
        {showConsent ? (
          <InfoBox mb={0} style={{ maxHeight: undefined }}>
            <ThemedText style={styles.privacyTitle}>
              {t('question.photo.privacyTitle')}
            </ThemedText>
            <ThemedText style={styles.privacyNotice}>
              {t('question.photo.privacyNotice')}
            </ThemedText>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityLabel={t('question.photo.consent')}
              accessibilityState={{ checked: consented, disabled: sending }}
              disabled={sending}
              onPress={onConsentToggle}
              style={styles.consentRow}
            >
              <View
                style={[
                  styles.checkbox,
                  consented ? styles.checkboxChecked : null,
                ]}
              >
                {consented ? (
                  <ThemedText style={styles.checkmark}>✓</ThemedText>
                ) : null}
              </View>
              <ThemedText style={styles.consentText}>
                {t('question.photo.consent')}
              </ThemedText>
            </Pressable>
          </InfoBox>
        ) : null}
        <InfoBox mb={0}>
          <View style={globalStyles.qrCodeStyles.buttonRow}>
            <UIButton
              icon="recycle"
              color={Colors.dhbwGray}
              disabled={sending}
              onPress={onNewPhoto}
            >
              {t('question.photo.new')}
            </UIButton>
            <UIButton
              icon="envelope"
              disabled={
                showOfflineNotice || sending || (showConsent && !consented)
              }
              loading={sending}
              onPress={onSubmit}
            >
              {t('question.photo.send')}
            </UIButton>
            <UIButton
              color={Colors.dhbwGray}
              disabled={sending}
              onPress={onSurrender}
            >
              {t('common.surrender')}
            </UIButton>
          </View>
          {showOfflineNotice ? (
            <ThemedText
              style={[
                { textAlign: 'center', marginTop: 10, opacity: 0.85 },
                s.text,
              ]}
            >
              {t('question.photo.offlineNotice')}
            </ThemedText>
          ) : null}
        </InfoBox>
      </VStack>
    </QuestionLayout>
  );
}

export default function UploadPhotoQuestion({ question }: QuestionProps) {
  const [picture, setPicture] = useState<Picture | null>(null);
  const [consented, setConsented] = useState(false);
  const [sending, setSending] = useState(false);
  const cameraRef = useRef<CameraView | null>(null);
  const mountedRef = useRef(true);
  const pictureUriRef = useRef<string | null>(null);
  const takingPictureRef = useRef(false);
  // Photo submit and surrender both save the answer to this question. The
  // server keeps the first one, so only one of them may run at a time.
  const submittingRef = useRef(false);
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const { t } = useLanguage();
  const { submitting: surrendering, surrender } = useAnswerSubmission(question);
  const s = useAppStyles();
  const online = useSelector(() => outbox$.online.get());

  const team = store$.team.get();

  const discardPicture = (uri: string | null = pictureUriRef.current) => {
    if (!uri) return;
    if (pictureUriRef.current === uri) {
      pictureUriRef.current = null;
    }
    deleteTemporaryPhoto(uri);
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pictureUriRef.current && !submittingRef.current) {
        discardPicture(pictureUriRef.current);
      }
    };
  }, []);

  const handleSurrender = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    try {
      await surrender({
        errorMessageKey: 'question.error.surrender',
        onConfirmed: () => {
          discardPicture();
          setPicture(null);
        },
      });
    } finally {
      submittingRef.current = false;
      if (!mountedRef.current) {
        discardPicture();
      }
    }
  };

  if (!permission) return <View />;

  if (!permission.granted) {
    return (
      <QuestionLayout hint={question.hint} s={s}>
        <CameraPermissionPrompt
          questionText={question.question}
          canAskAgain={permission.canAskAgain}
          onRequestPermission={requestPermission}
          onRefreshPermission={getPermission}
          onSurrender={handleSurrender}
        />
      </QuestionLayout>
    );
  }

  const handleTakePicture = async () => {
    if (takingPictureRef.current || submittingRef.current) return;
    takingPictureRef.current = true;
    try {
      const pic = await (cameraRef.current as any)?.takePictureAsync();
      if (!pic?.uri) return;
      if (!mountedRef.current || submittingRef.current) {
        deleteTemporaryPhoto(pic.uri);
        return;
      }
      if (pictureUriRef.current && pictureUriRef.current !== pic.uri) {
        discardPicture(pictureUriRef.current);
      }
      pictureUriRef.current = pic.uri;
      setConsented(false);
      setPicture(pic);
    } catch (error) {
      console.error('Error taking picture', error);
    } finally {
      takingPictureRef.current = false;
    }
  };

  const handleSubmitPhoto = async () => {
    if (!picture?.uri || (team?.id && !consented) || submittingRef.current)
      return;
    const submittedUri = picture.uri;
    submittingRef.current = true;
    setSending(true);
    try {
      if (!team?.id) {
        await submitAnswerAndAdvance({
          teamId: null,
          questionId: question.id,
          pointsAwarded: 0,
          isCorrect: false,
          showTourFeedback: false,
        });
        discardPicture(submittedUri);
        return;
      }

      const result = await submitPhotoAnswerAndAdvance({
        teamId: team.id,
        questionId: question.id,
        pointsAwarded: 0,
        imageUri: submittedUri,
      });
      if (result.status === 'requires_online') {
        Alert.alert(t('common.offline'), t('question.photo.offlineMessage'));
      } else {
        discardPicture(submittedUri);
      }
    } catch (e) {
      console.error('Error submitting photo answer:', e);
      Alert.alert(t('common.errorTitle'), t('question.error.submitPhoto'));
    } finally {
      submittingRef.current = false;
      if (!mountedRef.current) {
        discardPicture();
      } else {
        setSending(false);
      }
    }
  };

  if (picture) {
    return (
      <ImagePreview
        consented={consented}
        onConsentToggle={() => setConsented((current) => !current)}
        onNewPhoto={() => {
          if (sending) return;
          discardPicture();
          setConsented(false);
          setPicture(null);
        }}
        onSubmit={handleSubmitPhoto}
        onSurrender={handleSurrender}
        picture={picture}
        question={question}
        sending={sending}
        showOfflineNotice={!!team?.id && !online}
        showConsent={!!team?.id}
        s={s}
        t={t}
      />
    );
  }

  return (
    <PhotoCamera
      cameraRef={cameraRef}
      disabled={surrendering}
      onSurrender={handleSurrender}
      onTakePicture={handleTakePicture}
      question={question}
      s={s}
      t={t}
    />
  );
}

const styles = StyleSheet.create({
  privacyTitle: {
    fontWeight: '700',
    marginBottom: 8,
  },
  privacyNotice: {
    marginBottom: 16,
  },
  consentRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
    minHeight: 44,
  },
  checkbox: {
    alignItems: 'center',
    borderColor: Colors.dhbwGray,
    borderRadius: 4,
    borderWidth: 2,
    height: 24,
    justifyContent: 'center',
    width: 24,
  },
  checkboxChecked: {
    backgroundColor: Colors.dhbwRed,
    borderColor: Colors.dhbwRed,
  },
  checkmark: {
    color: '#fff',
    fontWeight: '700',
  },
  consentText: {
    flex: 1,
  },
});
