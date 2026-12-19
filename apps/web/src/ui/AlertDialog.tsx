import type { ReactNode } from 'react';
import { Dialog } from 'react-aria-components/Dialog';
import { Heading } from 'react-aria-components/Heading';
import { Modal, ModalOverlay } from 'react-aria-components/Modal';
import { Text } from 'react-aria-components/Text';
import './ui.css';

interface AlertDialogProps {
  title: ReactNode;
  description: ReactNode;
  children?: ReactNode;
  actions: ReactNode;
  onDismiss: () => void;
  isKeyboardDismissDisabled?: boolean;
}

/** Mount to open. The caller handles dismissing and owns the action state. */
export function AlertDialog({ title, description, children, actions, onDismiss, isKeyboardDismissDisabled }: AlertDialogProps) {
  return (
    <ModalOverlay
      className="ui-alert-backdrop"
      isOpen
      isKeyboardDismissDisabled={isKeyboardDismissDisabled}
      onOpenChange={open => { if (!open) onDismiss(); }}
    >
      <Modal className="ui-alert-modal">
        <Dialog role="alertdialog" className="ui-alert-dialog">
          <Heading slot="title">{title}</Heading>
          <Text slot="description" elementType="p">{description}</Text>
          {children}
          <div className="ui-alert-actions">{actions}</div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
