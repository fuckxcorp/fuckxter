export type FeedTab = "foryou" | "latest" | "following";
export type PostVisibility = "public" | "mutual" | "private";
export type DmPolicy = "everyone" | "mutual" | "nobody";
export type NotificationType =
  "reply" | "like" | "repost" | "follow" | "system";

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

export interface FeedUser {
  id: string;
  name: string;
  handle: string;
  verified?: boolean;
  avatarUrl?: string | null;
}

export interface PostStats {
  replies: number;
  reposts: number;
  likes: number;
  views: number;
}

export interface PostMedia {
  id: string;
  url: string;
  alt: string;
  contentType: string;
  byteSize: number;
  hdr?: boolean;
}

export interface Post {
  id: string;
  slug: string;
  sourcePostId?: string;
  repostKind?: "repost" | "quote";
  source?: Post | null;
  author: FeedUser;
  text: string;
  createdAt: string;
  visibility?: PostVisibility;
  stats: PostStats;
  media?: PostMedia[];
  viewer?: {
    liked: boolean;
    reposted: boolean;
    saved: boolean;
    followingAuthor?: boolean;
    isAuthor?: boolean;
  };
}

export interface FeedPage {
  tab: FeedTab;
  posts: Post[];
  nextCursor: string | null;
}

export interface UserPostPage {
  posts: Post[];
  nextCursor: string | null;
}

export interface LikeResult {
  id: string;
  liked: boolean;
  likes: number;
}

export interface RepostResult {
  threadId?: string | null;
  post?: Post;
  id: string;
  reposted: boolean;
  reposts: number;
}

export interface UserSummary {
  id: string;
  name: string;
  handle: string;
  verified?: boolean;
  bio: string;
  avatarUrl: string | null;
  createdAt: string;
  stats: {
    posts: number;
    followers: number;
    following: number;
  };
}

export interface SearchResult {
  query: string;
  users: UserSummary[];
  posts: Post[];
}

export interface Comment {
  id: string;
  author: FeedUser;
  text: string;
  media?: PostMedia[];
  createdAt: string;
  parent?: {
    id: string;
    handle: string;
    name: string;
    text: string;
  } | null;
  stats: {
    likes: number;
    reposts: number;
  };
  viewer: {
    liked: boolean;
    reposted: boolean;
  };
}

export interface CommentPage {
  comments: Comment[];
  total: number;
  nextCursor?: string | null;
}

export interface DirectMessage {
  id: string;
  body: string;
  createdAt: string;
  mine: boolean;
  read: boolean;
}

export interface Conversation {
  id: string;
  other: FeedUser;
  lastMessageAt: string;
  unread: number;
  lastMessage: { body: string; mine: boolean; createdAt: string } | null;
}

export interface MessageSuggestion extends FeedUser {
  mutual: boolean;
  hasThread: boolean;
  canDm: boolean;
}

export interface ConversationListPage {
  threads: Conversation[];
  unread: number;
  suggestions?: MessageSuggestion[];
}

export interface ConversationPage {
  user: FeedUser;
  nextCursor?: string | null;
  latestCursor?: string | null;
  nextAfter?: string | null;
  messages: DirectMessage[];
  unread: number;
  canSend?: boolean;
  dmPolicy?: DmPolicy;
  hint?: string | null;
}

export interface UserProfile {
  id: string;
  handle: string;
  name: string;
  verified?: boolean;
  bio: string;
  region: string;
  gender: string;
  birthday: string;
  createdAt: string;
  avatarUrl: string | null;
  headerUrl: string | null;
  stats: {
    posts: number;
    followers: number;
    following: number;
  };
  viewer: {
    following: boolean;
    blocked?: boolean;
    canMessage?: boolean;
  };
  deleted?: boolean;
}

export interface AccountProfile {
  name: string;
  handle: string;
  bio: string;
  email: string;
  region: string;
  gender: string;
  birthday: string;
}

export interface Account {
  id: string;
  profile: AccountProfile;
  avatarUrl: string | null;
  headerUrl: string | null;
  twoFactorEnabled: boolean;
  recoveryCodeCount: number;
  dmPolicy?: DmPolicy;
  createdAt: string;
}

export interface S3Config {
  id?: string;
  name?: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  pathStyle: boolean;
  isDefault?: boolean;
  enabled?: boolean;
}

export interface StorageOption {
  id: string;
  name: string;
  bucket: string;
  isDefault: boolean;
}

export interface Notification {
  id: string;
  type: NotificationType;
  createdAt: string;
  read: boolean;
  actor: FeedUser | null;
  post: {
    id: string;
    slug: string;
    authorHandle: string;
    text: string;
  } | null;
  comment: {
    id: string;
    text: string;
  } | null;
  data: Record<string, unknown>;
}

export interface NotificationPage {
  notices: Notification[];
  nextCursor: string | null;
  unread: number;
}

export interface UnreadCounts {
  notifications: number;
  messages: number;
}
