import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, Copy, X } from 'lucide-react';
import type { ModelRoutingConfig } from '../../../../../config/schemas/modelRoutingConfig';

interface JsonConfigModalProps {
  open: boolean;
  config: ModelRoutingConfig;
  onClose: () => void;
}

export const JsonConfigModal: React.FC<JsonConfigModalProps> = ({ open, config, onClose }) => {
  const [copied, setCopied] = useState(false);
  const formatted = JSON.stringify(config, null, 2);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="imp-radix-overlay" />
        <Dialog.Content className="app-modal routing-json-modal" aria-describedby={undefined}>
          <div className="app-modal-header">
            <Dialog.Title className="app-modal-title">model-routing.config.json</Dialog.Title>
            <div className="routing-json-modal-actions">
              <button type="button" className="btn-secondary btn-sm btn-with-icon" onClick={handleCopy}>
                {copied ? <Check size={14} /> : <Copy size={14} />}
                <span>{copied ? 'Copied' : 'Copy JSON'}</span>
              </button>
              <button type="button" className="icon-btn" onClick={onClose} aria-label="Close JSON viewer">
                <X size={16} />
              </button>
            </div>
          </div>
          <div className="app-modal-body">
            <pre className="routing-json-pre">
              <code>{formatted}</code>
            </pre>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
