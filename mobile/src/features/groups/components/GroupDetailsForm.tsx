import React, { useState } from 'react';
import { View } from 'react-native';
import { AppInput } from '@/components/ui/AppInput';
import { Button } from '@/components/ui/Button';
import { useTheme } from '@/theme';
import type { GroupDetail, GroupUpdateInput } from '../types';
import {
  toGroupUpdate,
  validateGroupDetails,
  type GroupDetailsFormErrors,
  type GroupDetailsFormValues,
} from '../utils/groupSettings';
import { GROUP_DESCRIPTION_MAX_LENGTH, GROUP_NAME_MAX_LENGTH } from '../utils/validation';

export interface GroupDetailsFormProps {
  group: GroupDetail;
  isSaving: boolean;
  onSave: (update: GroupUpdateInput) => Promise<boolean>;
}

/** Admin-only name and description editor on the group settings screen (T-59 / US-21). */
export function GroupDetailsForm({ group, isSaving, onSave }: GroupDetailsFormProps) {
  const theme = useTheme();
  const [values, setValues] = useState<GroupDetailsFormValues>({
    name: group.name,
    description: group.description ?? '',
  });
  const [errors, setErrors] = useState<GroupDetailsFormErrors>({});
  const update = toGroupUpdate(values, group);

  const change = (field: keyof GroupDetailsFormValues) => (text: string) => {
    setValues((prev) => ({ ...prev, [field]: text }));
    setErrors((prev) => ({ ...prev, [field]: undefined }));
  };

  const save = async () => {
    const found = validateGroupDetails(values);
    setErrors(found);
    if (Object.keys(found).length > 0 || update === null) return;
    await onSave(update);
  };

  return (
    <View style={{ gap: theme.spacing.md }}>
      <AppInput
        label="Group name"
        value={values.name}
        onChangeText={change('name')}
        error={errors.name}
        maxLength={GROUP_NAME_MAX_LENGTH}
        autoCapitalize="words"
        returnKeyType="next"
        disabled={isSaving}
      />
      <AppInput
        label="Description (optional)"
        placeholder="What is this group for?"
        value={values.description}
        onChangeText={change('description')}
        error={errors.description}
        maxLength={GROUP_DESCRIPTION_MAX_LENGTH}
        multiline
        disabled={isSaving}
      />
      <Button
        label="Save changes"
        fullWidth
        loading={isSaving}
        disabled={update === null}
        accessibilityHint="Saves the new name and description, and tells the other members"
        onPress={save}
      />
    </View>
  );
}
