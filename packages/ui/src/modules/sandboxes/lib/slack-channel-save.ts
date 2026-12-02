export function planSlackChannelSave(args: {
  agentId: string;
  channel:
    | {
        slackChannelId: string;
        ambient?: boolean;
        history?: boolean;
        postOnly?: boolean;
        customEmoji?: string[] | null;
      }
    | undefined;
  values: {
    channelId: string;
    ambient: boolean;
    history: boolean;
    postOnly?: boolean;
    customEmoji?: string[] | null;
  };
}): {
  id: string;
  slackChannelId: string;
  ambient?: boolean;
  history?: boolean;
  postOnly?: boolean;
  customEmoji?: string[] | null;
} | null {
  const { agentId, channel, values } = args;
  const customEmoji = values.customEmoji ?? null;
  const emojiChanged =
    JSON.stringify(customEmoji) !==
    JSON.stringify(channel?.customEmoji ?? null);
  const emoji = emojiChanged ? { customEmoji } : {};

  const postOnly = values.postOnly ?? false;
  const ambient = !postOnly && values.ambient;
  const history = !postOnly && values.history;
  if (!channel)
    return {
      id: agentId,
      slackChannelId: values.channelId,
      ...(ambient ? { ambient: true } : {}),
      ...(history ? { history: true } : {}),
      ...(postOnly ? { postOnly: true } : {}),
      ...emoji,
    };
  const postOnlyChanged = postOnly !== (channel.postOnly ?? false);
  const ambientChanged = ambient !== (channel.ambient ?? false);
  const historyChanged = history !== (channel.history ?? false);
  if (!ambientChanged && !historyChanged && !postOnlyChanged && !emojiChanged)
    return null;
  return {
    id: agentId,
    slackChannelId: channel.slackChannelId,
    ...(postOnlyChanged ? { postOnly } : {}),
    ...(ambientChanged && !postOnly ? { ambient } : {}),
    ...(historyChanged && !postOnly ? { history } : {}),
    ...emoji,
  };
}
