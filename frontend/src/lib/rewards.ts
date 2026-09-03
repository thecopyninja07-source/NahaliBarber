// frontend/src/lib/rewards.ts
// The loyalty rewards are seeded with English names/descriptions in
// src/migrations/schema.sql. Map those known seed rewards to i18n keys so the
// French and Arabic UIs never leak English. Custom owner-created rewards keep
// their raw name/description.
type Translate = (key: string, params?: Record<string, string | number>) => string;

const SEED_REWARD_KEYS: Record<string, { name: string; description: string }> = {
  '10% Discount': {
    name: 'loyalty.rewards.discount10.name',
    description: 'loyalty.rewards.discount10.description',
  },
  'Free Beard Trim': {
    name: 'loyalty.rewards.beardTrim.name',
    description: 'loyalty.rewards.beardTrim.description',
  },
  'Free Haircut': {
    name: 'loyalty.rewards.freeHaircut.name',
    description: 'loyalty.rewards.freeHaircut.description',
  },
};

export function getRewardName(reward: { name?: string } | null | undefined, t: Translate): string {
  const key = reward?.name ? SEED_REWARD_KEYS[reward.name] : null;
  return key ? t(key.name) : (reward?.name || '');
}

export function getRewardDescription(
  reward: { name?: string; description?: string } | null | undefined,
  t: Translate
): string {
  const key = reward?.name ? SEED_REWARD_KEYS[reward.name] : null;
  return key ? t(key.description) : (reward?.description || '');
}
