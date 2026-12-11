import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import UploadPhotoQuestion from '../UploadPhotoQuestion';
import { Question } from '@/types/rallye';
import { confirm } from '@/utils/ConfirmAlert';
import { store$ } from '@/services/storage/Store';

const mockSubmitAnswerAndAdvance = jest.fn();
const mockSubmitPhotoAnswerAndAdvance = jest.fn();
const mockFile = jest.fn();
const mockDeleteFile = jest.fn();

jest.mock('expo-file-system', () => ({
  File: function (...args: unknown[]) {
    return mockFile(...args);
  },
}));

jest.mock('@/services/storage/answerSubmission', () => ({
  submitAnswerAndAdvance: (...args: unknown[]) =>
    mockSubmitAnswerAndAdvance(...args),
  submitPhotoAnswerAndAdvance: (...args: unknown[]) =>
    mockSubmitPhotoAnswerAndAdvance(...args),
}));

jest.mock('@/services/storage/Store', () => ({
  store$: {
    team: { get: jest.fn(() => ({ id: 1 })) },
  },
}));

jest.mock('@/services/storage/offlineOutbox', () => ({
  outbox$: {
    online: { get: jest.fn(() => true) },
  },
}));

jest.mock('@legendapp/state/react', () => ({
  useSelector: (selector: () => unknown) => selector(),
}));

jest.mock('@/utils/LanguageContext', () => ({
  useLanguage: () => ({
    t: (key: string) => key,
  }),
}));

jest.mock('@/utils/AppStyles', () => ({
  useAppStyles: () => ({ text: {}, muted: {}, screen: {} }),
}));

jest.mock('@/utils/ConfirmAlert', () => ({
  confirm: jest.fn(() => Promise.resolve(true)),
}));

const mockedConfirm = jest.mocked(confirm);

const mockTakePictureAsync = jest.fn();
const mockUseCameraPermissions = jest.fn();

jest.mock('expo-camera', () => {
  const ReactActual = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    CameraView: ReactActual.forwardRef(
      (props: Record<string, unknown>, ref: unknown) => {
        ReactActual.useImperativeHandle(ref, () => ({
          takePictureAsync: mockTakePictureAsync,
        }));
        return <View testID="camera-view" {...props} />;
      }
    ),
    useCameraPermissions: () => mockUseCameraPermissions(),
  };
});

jest.mock('@/components/themed/ThemedView', () => {
  const { View } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: ({ children }: { children: React.ReactNode }) => (
      <View>{children}</View>
    ),
  };
});

jest.mock('@/components/themed/ThemedText', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: ({ children }: { children: React.ReactNode }) => (
      <Text>{children}</Text>
    ),
  };
});

jest.mock('@/components/ui/InfoBox', () => {
  const { View } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: ({ children }: { children: React.ReactNode }) => (
      <View>{children}</View>
    ),
  };
});

jest.mock('@/components/ui/VStack', () => {
  const { View } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: ({ children }: { children: React.ReactNode }) => (
      <View>{children}</View>
    ),
  };
});

jest.mock('@/components/ui/Hint', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: ({ hint }: { hint: string }) => <Text testID="hint">{hint}</Text>,
  };
});

jest.mock('@/components/ui/UIButton', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: ({
      children,
      onPress,
      disabled,
      icon,
    }: {
      children: React.ReactNode;
      onPress?: () => void;
      disabled?: boolean;
      icon?: string;
    }) => (
      <Text
        testID={`button-${icon ?? 'default'}`}
        onPress={disabled ? undefined : onPress}
      >
        {children}
      </Text>
    ),
  };
});

const baseQuestion: Question = {
  id: 42,
  question: 'Take a photo of the library',
  question_type: 'upload',
  point_value: 10,
  hint: null,
};

describe('UploadPhotoQuestion', () => {
  let alertSpy: jest.SpyInstance;
  let consoleSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .mocked(store$.team.get)
      .mockReturnValue({ id: 1 } as ReturnType<typeof store$.team.get>);
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockUseCameraPermissions.mockReturnValue([{ granted: true }, jest.fn()]);
    mockTakePictureAsync.mockResolvedValue({ uri: 'file://photo.jpg' });
    mockFile.mockReturnValue({ delete: mockDeleteFile });
    mockSubmitPhotoAnswerAndAdvance.mockResolvedValue({ status: 'success' });
    mockSubmitAnswerAndAdvance.mockResolvedValue(undefined);
  });

  afterEach(() => {
    alertSpy.mockRestore();
    consoleSpy.mockRestore();
  });

  describe('PhotoCamera', () => {
    it('renders camera view when permission is granted', async () => {
      const { getByTestId, getByText } = await render(
        <UploadPhotoQuestion question={baseQuestion} />
      );

      expect(getByTestId('upload-photo-scroll')).toBeTruthy();
      expect(getByTestId('camera-view')).toBeTruthy();
      expect(getByText('Take a photo of the library')).toBeTruthy();
      expect(getByText('question.photo.take')).toBeTruthy();
      expect(getByText('question.photo.switch')).toBeTruthy();
    });

    it('takes a picture and switches to preview', async () => {
      const { getByTestId, queryByTestId } = await render(
        <UploadPhotoQuestion question={baseQuestion} />
      );

      await fireEvent.press(getByTestId('button-camera'));

      await waitFor(() => {
        expect(mockTakePictureAsync).toHaveBeenCalled();
      });

      await waitFor(() => {
        expect(queryByTestId('camera-view')).toBeNull();
      });
    });

    it('ignores concurrent camera captures while a photo is already being taken', async () => {
      let finishCapture!: (value: { uri: string }) => void;
      mockTakePictureAsync.mockReturnValueOnce(
        new Promise((resolve) => {
          finishCapture = resolve;
        })
      );

      const { getByTestId, queryByTestId } = await render(
        <UploadPhotoQuestion question={baseQuestion} />
      );

      const firstCapture = fireEvent.press(getByTestId('button-camera'));
      await waitFor(() => {
        expect(mockTakePictureAsync).toHaveBeenCalledTimes(1);
      });
      await fireEvent.press(getByTestId('button-camera'));

      expect(mockTakePictureAsync).toHaveBeenCalledTimes(1);

      await act(async () => {
        finishCapture({ uri: 'file://photo-1.jpg' });
      });
      await firstCapture;

      expect(queryByTestId('camera-view')).toBeNull();
    });

    it('toggles camera facing direction', async () => {
      const { getByTestId } = await render(
        <UploadPhotoQuestion question={baseQuestion} />
      );

      const switchButton = getByTestId('button-camera-rotate');
      await fireEvent.press(switchButton);
      // The facing state is internal, but we verify the button exists and is pressable
      expect(switchButton).toBeTruthy();
    });

    it('renders hint when provided', async () => {
      const questionWithHint = {
        ...baseQuestion,
        hint: 'Look near the entrance',
      };
      const { getByTestId } = await render(
        <UploadPhotoQuestion question={questionWithHint} />
      );

      expect(getByTestId('hint')).toBeTruthy();
    });
  });

  describe('ImagePreview', () => {
    async function renderWithPicture() {
      const result = await render(
        <UploadPhotoQuestion question={baseQuestion} />
      );
      await fireEvent.press(result.getByTestId('button-camera'));
      await waitFor(() => {
        expect(result.queryByTestId('camera-view')).toBeNull();
      });
      return result;
    }

    it('shows image preview after taking a picture', async () => {
      const { getByText, getByRole } = await renderWithPicture();

      expect(getByText('question.photo.new')).toBeTruthy();
      expect(getByText('question.photo.send')).toBeTruthy();
      expect(getByText('question.photo.privacyTitle')).toBeTruthy();
      expect(getByText('question.photo.privacyNotice')).toBeTruthy();
      expect(
        getByRole('checkbox', {
          name: 'question.photo.consent',
          checked: false,
        })
      ).toBeTruthy();
    });

    it('sends only after consent is given', async () => {
      const { getByTestId, getByRole } = await renderWithPicture();

      await fireEvent.press(getByTestId('button-envelope'));
      expect(mockSubmitPhotoAnswerAndAdvance).not.toHaveBeenCalled();

      const checkbox = getByRole('checkbox', {
        name: 'question.photo.consent',
      });
      await fireEvent.press(checkbox);
      expect(getByRole('checkbox', { checked: true })).toBeTruthy();
      await fireEvent.press(getByTestId('button-envelope'));

      await waitFor(() => {
        expect(mockSubmitPhotoAnswerAndAdvance).toHaveBeenCalledTimes(1);
      });
    });

    it('allows taking a new photo', async () => {
      const { getByTestId, queryByTestId } = await renderWithPicture();

      await fireEvent.press(getByTestId('button-recycle'));

      await waitFor(() => {
        expect(queryByTestId('camera-view')).toBeTruthy();
      });
    });

    it('requires fresh consent for a new photo', async () => {
      const { getByTestId, getByRole, queryByTestId } =
        await renderWithPicture();

      await fireEvent.press(getByRole('checkbox'));
      await fireEvent.press(getByTestId('button-recycle'));
      await waitFor(() => {
        expect(queryByTestId('camera-view')).toBeTruthy();
      });
      await fireEvent.press(getByTestId('button-camera'));
      await waitFor(() => {
        expect(getByRole('checkbox', { checked: false })).toBeTruthy();
      });

      await fireEvent.press(getByTestId('button-envelope'));
      expect(mockSubmitPhotoAnswerAndAdvance).not.toHaveBeenCalled();
    });

    it('submits photo with zero points and advances on success', async () => {
      const { getByTestId, getByRole } = await renderWithPicture();

      await fireEvent.press(getByRole('checkbox'));
      await fireEvent.press(getByTestId('button-envelope'));

      await waitFor(() => {
        expect(mockSubmitPhotoAnswerAndAdvance).toHaveBeenCalledWith({
          teamId: 1,
          questionId: 42,
          pointsAwarded: 0,
          imageUri: 'file://photo.jpg',
        });
      });
    });

    it('advances without awarding points when no team is selected', async () => {
      jest.mocked(store$.team.get).mockReturnValue(null);
      const { getByTestId, queryByRole } = await renderWithPicture();

      expect(queryByRole('checkbox')).toBeNull();
      await fireEvent.press(getByTestId('button-envelope'));

      await waitFor(() => {
        expect(mockSubmitAnswerAndAdvance).toHaveBeenCalledWith({
          teamId: null,
          questionId: 42,
          pointsAwarded: 0,
          isCorrect: false,
          showTourFeedback: false,
        });
      });
      expect(mockSubmitPhotoAnswerAndAdvance).not.toHaveBeenCalled();
    });

    it('shows alert when photo requires online but user is offline', async () => {
      mockSubmitPhotoAnswerAndAdvance.mockResolvedValueOnce({
        status: 'requires_online',
      });

      const { getByTestId, getByRole } = await renderWithPicture();

      await fireEvent.press(getByRole('checkbox'));
      await fireEvent.press(getByTestId('button-envelope'));

      await waitFor(() => {
        expect(Alert.alert).toHaveBeenCalledWith(
          'common.offline',
          'question.photo.offlineMessage'
        );
      });
    });

    it('does not surrender while the photo is being sent', async () => {
      let finishUpload!: (value: { status: string }) => void;
      mockSubmitPhotoAnswerAndAdvance.mockReturnValueOnce(
        new Promise((resolve) => {
          finishUpload = resolve;
        })
      );
      const { getByTestId, getByRole, getByText } = await renderWithPicture();

      await fireEvent.press(getByRole('checkbox'));
      // fireEvent settles with the handler, which stays pending here.
      const send = fireEvent.press(getByTestId('button-envelope'));
      await waitFor(() => {
        expect(mockSubmitPhotoAnswerAndAdvance).toHaveBeenCalledTimes(1);
      });
      await fireEvent.press(getByText('common.surrender'));
      await act(async () => {
        finishUpload({ status: 'sent' });
      });
      await send;

      expect(mockedConfirm).not.toHaveBeenCalled();
      expect(mockSubmitAnswerAndAdvance).not.toHaveBeenCalled();
    });

    it('shows error alert on submit failure', async () => {
      mockSubmitPhotoAnswerAndAdvance.mockRejectedValueOnce(
        new Error('Upload failed')
      );

      const { getByTestId, getByRole } = await renderWithPicture();

      await fireEvent.press(getByRole('checkbox'));
      await fireEvent.press(getByTestId('button-envelope'));

      await waitFor(() => {
        expect(Alert.alert).toHaveBeenCalledWith(
          'common.errorTitle',
          'question.error.submitPhoto'
        );
      });
      expect(mockDeleteFile).not.toHaveBeenCalled();
    });

    it('deletes the temporary camera photo when retaking a photo', async () => {
      const { getByTestId } = await renderWithPicture();

      await fireEvent.press(getByTestId('button-recycle'));

      expect(mockFile).toHaveBeenCalledWith('file://photo.jpg');
      expect(mockDeleteFile).toHaveBeenCalledTimes(1);
    });

    it('deletes the temporary camera photo once after a successful upload', async () => {
      const { getByTestId, getByRole, unmount } = await renderWithPicture();

      await fireEvent.press(getByRole('checkbox'));
      await fireEvent.press(getByTestId('button-envelope'));

      await waitFor(() => {
        expect(mockDeleteFile).toHaveBeenCalledTimes(1);
      });
      expect(mockFile).toHaveBeenCalledWith('file://photo.jpg');

      await unmount();
      expect(mockDeleteFile).toHaveBeenCalledTimes(1);
    });

    it('keeps the temporary camera photo when offline so the user can retry', async () => {
      mockSubmitPhotoAnswerAndAdvance.mockResolvedValueOnce({
        status: 'requires_online',
      });

      const { getByTestId, getByRole } = await renderWithPicture();

      await fireEvent.press(getByRole('checkbox'));
      await fireEvent.press(getByTestId('button-envelope'));

      await waitFor(() => {
        expect(Alert.alert).toHaveBeenCalledWith(
          'common.offline',
          'question.photo.offlineMessage'
        );
      });
      expect(mockDeleteFile).not.toHaveBeenCalled();
    });

    it('deletes the temporary camera photo on unmount when leaving the preview', async () => {
      const { unmount } = await renderWithPicture();

      await unmount();

      expect(mockFile).toHaveBeenCalledWith('file://photo.jpg');
      expect(mockDeleteFile).toHaveBeenCalledTimes(1);
    });

    it('waits to delete the temporary photo if unmounted while upload is still in flight', async () => {
      let finishUpload!: (value: { status: string }) => void;
      mockSubmitPhotoAnswerAndAdvance.mockReturnValueOnce(
        new Promise((resolve) => {
          finishUpload = resolve;
        })
      );
      const { getByTestId, getByRole, unmount } = await renderWithPicture();

      await fireEvent.press(getByRole('checkbox'));
      const send = fireEvent.press(getByTestId('button-envelope'));
      await waitFor(() => {
        expect(mockSubmitPhotoAnswerAndAdvance).toHaveBeenCalledTimes(1);
      });

      await unmount();
      expect(mockDeleteFile).not.toHaveBeenCalled();

      await act(async () => {
        finishUpload({ status: 'sent' });
      });
      await send;

      expect(mockDeleteFile).toHaveBeenCalledTimes(1);
    });

    it('deletes the temporary camera photo if unmounted before a surrender dialog is canceled', async () => {
      let resolveConfirm!: (value: boolean) => void;
      mockedConfirm.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveConfirm = resolve;
        })
      );
      const { getByText, unmount } = await renderWithPicture();

      const surrenderPress = fireEvent.press(getByText('common.surrender'));
      await waitFor(() => {
        expect(mockedConfirm).toHaveBeenCalledTimes(1);
      });

      await unmount();
      expect(mockDeleteFile).not.toHaveBeenCalled();

      await act(async () => {
        resolveConfirm(false);
      });
      await surrenderPress;

      expect(mockFile).toHaveBeenCalledWith('file://photo.jpg');
      expect(mockDeleteFile).toHaveBeenCalledTimes(1);
    });
  });

  describe('Permission handling', () => {
    it('shows permission request UI when not granted', async () => {
      mockUseCameraPermissions.mockReturnValue([
        { granted: false, canAskAgain: true },
        jest.fn(),
      ]);

      const { getByText } = await render(
        <UploadPhotoQuestion question={baseQuestion} />
      );

      expect(getByText('question.camera.needAccess')).toBeTruthy();
      expect(getByText('question.camera.allow')).toBeTruthy();
    });

    it('renders empty view while permission is loading', async () => {
      mockUseCameraPermissions.mockReturnValue([null, jest.fn()]);

      const { toJSON } = await render(
        <UploadPhotoQuestion question={baseQuestion} />
      );

      // Should render minimal/empty view
      expect(toJSON()).toBeTruthy();
    });
  });

  describe('Surrender', () => {
    it('calls submitAnswerAndAdvance with zero points on surrender', async () => {
      mockedConfirm.mockResolvedValueOnce(true);

      const { getByText } = await render(
        <UploadPhotoQuestion question={baseQuestion} />
      );

      await fireEvent.press(getByText('common.surrender'));

      await waitFor(() => {
        expect(mockSubmitAnswerAndAdvance).toHaveBeenCalledWith({
          teamId: 1,
          questionId: 42,
          pointsAwarded: 0,
          isCorrect: false,
          showTourFeedback: false,
        });
      });
    });

    it('does not surrender when user cancels confirmation', async () => {
      mockedConfirm.mockResolvedValueOnce(false);

      const { getByText } = await render(
        <UploadPhotoQuestion question={baseQuestion} />
      );

      await fireEvent.press(getByText('common.surrender'));

      await waitFor(() => {
        expect(mockedConfirm).toHaveBeenCalled();
      });

      expect(mockSubmitAnswerAndAdvance).not.toHaveBeenCalled();
    });

    it('does not submit a new photo while the surrender is being saved', async () => {
      mockSubmitAnswerAndAdvance.mockReturnValueOnce(new Promise(() => {}));
      const { getByTestId, getByText, queryByTestId, queryByRole } =
        await render(<UploadPhotoQuestion question={baseQuestion} />);

      // fireEvent settles with the handler, which stays pending here.
      void fireEvent.press(getByText('common.surrender'));
      await waitFor(() => {
        expect(mockSubmitAnswerAndAdvance).toHaveBeenCalledTimes(1);
      });
      // Try to answer with a new photo by any path the screen still offers.
      await fireEvent.press(getByTestId('button-camera'));
      const consent = queryByRole('checkbox');
      if (consent) await fireEvent.press(consent);
      const send = queryByTestId('button-envelope');
      if (send) await fireEvent.press(send);

      expect(mockSubmitPhotoAnswerAndAdvance).not.toHaveBeenCalled();
    });

    it('sends a photo after the surrender was cancelled', async () => {
      mockedConfirm.mockResolvedValueOnce(false);
      const { getByTestId, getByRole, getByText } = await render(
        <UploadPhotoQuestion question={baseQuestion} />
      );

      await fireEvent.press(getByText('common.surrender'));
      await waitFor(() => expect(mockedConfirm).toHaveBeenCalled());
      await fireEvent.press(getByTestId('button-camera'));
      await waitFor(() => expect(getByRole('checkbox')).toBeTruthy());
      await fireEvent.press(getByRole('checkbox'));
      await fireEvent.press(getByTestId('button-envelope'));

      await waitFor(() => {
        expect(mockSubmitPhotoAnswerAndAdvance).toHaveBeenCalledTimes(1);
      });
    });
  });
});
