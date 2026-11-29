import React, { memo } from 'react';
import type { FollowUpMessage } from '../../services/hybridAI';
import { rehydrateLocally, type VaultEntry } from '../../services/piiVault';
import { RichOutput } from '../RichOutput';

export interface FollowUpThreadProps {
  followUps: FollowUpMessage[];
  followUpStreaming: string;
  rehydrate: boolean;
  vault: VaultEntry[];
  vaultLookup: Record<string, VaultEntry>;
}

export const FollowUpThread: React.FC<FollowUpThreadProps> = memo(
  ({ followUps, followUpStreaming, rehydrate, vault, vaultLookup }) => {
    if (followUps.length === 0 && !followUpStreaming) return null;

    return (
      <div className="mt-6 space-y-4 border-t border-[var(--n-border)] pt-5">
        {followUps.map((msg) => {
          const text = rehydrate ? rehydrateLocally(msg.text, vault) : msg.text;
          return (
            <div key={msg.id}>
              {msg.role === 'user' ? (
                <p className="rounded-lg bg-[var(--n-surface)] px-3.5 py-2 text-[13.5px] font-medium text-[var(--n-text)]">
                  {text}
                </p>
              ) : (
                <div className="pl-1">
                  <RichOutput markdown={text} vaultLookup={vaultLookup} />
                </div>
              )}
            </div>
          );
        })}
        {followUpStreaming && (
          <div className="pl-1">
            <RichOutput
              markdown={rehydrate ? rehydrateLocally(followUpStreaming, vault) : followUpStreaming}
              vaultLookup={vaultLookup}
            />
          </div>
        )}
      </div>
    );
  }
);

FollowUpThread.displayName = 'FollowUpThread';
