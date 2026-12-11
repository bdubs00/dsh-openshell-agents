declare module "@deepseek-ai/dsh-client-ui-primitives" {
  import type * as React from "react";

  export type ButtonVariant = "primary" | "ghost" | "outline" | "toolbar";

  export const Button: React.ForwardRefExoticComponent<
    {
      variant?: ButtonVariant;
      size?: "md" | "sm";
      icon?: React.ReactNode;
      className?: string;
      children?: React.ReactNode;
    } & React.ButtonHTMLAttributes<HTMLButtonElement> &
      React.RefAttributes<HTMLButtonElement>
  >;

  export const Input: React.ForwardRefExoticComponent<
    {
      icon?: React.ReactNode;
      className?: string;
    } & React.InputHTMLAttributes<HTMLInputElement> &
      React.RefAttributes<HTMLInputElement>
  >;

  export function Switch(props: {
    checked: boolean;
    onChange: (next: boolean) => void;
    label: string;
    disabled?: boolean;
    title?: string;
    className?: string;
    autoFocus?: boolean;
    describedBy?: string;
  }): React.ReactElement;

  export interface MenuItem {
    id: string;
    label: React.ReactNode;
    disabled?: boolean;
    icon?: React.ReactNode;
    danger?: boolean;
  }

  export interface MenuSeparator {
    type: "separator";
    id: string;
  }

  export type MenuEntry = MenuItem | MenuSeparator;

  export function Menu(props: {
    open: boolean;
    anchor: React.ReactNode;
    items?: readonly MenuEntry[];
    children?: React.ReactNode;
    selectedId?: string;
    onSelect?: (id: string) => void;
    onClose: () => void;
    align?: "start" | "end";
    side?: "bottom" | "top" | "right";
    portal?: boolean;
    minWidthFromAnchor?: boolean;
    dense?: boolean;
    compact?: boolean;
    autoFocus?: boolean;
    className?: string;
    listClassName?: string;
  }): React.ReactElement;

  export function MenuItemButton(props: {
    children?: React.ReactNode;
    icon?: React.ReactNode;
    current?: boolean;
    disabled?: boolean;
    disabledReason?: string;
    danger?: boolean;
    separatorBefore?: boolean;
    onSelect: () => void;
  }): React.ReactElement;

  export function Modal(props: {
    open: boolean;
    onClose: () => void;
    title: string;
    closeLabel?: string;
    description?: string;
    children?: React.ReactNode;
    footer?: React.ReactNode;
    className?: string;
    contentClassName?: string;
    tone?: "warning";
    backdropBlur?: boolean;
    headless?: boolean;
  }): React.ReactElement | null;

  export function Tooltip(props: {
    label: React.ReactNode;
    side?: "top" | "bottom" | "left" | "right";
    portal?: boolean;
    disabled?: boolean;
    children?: React.ReactElement;
  }): React.ReactElement;

  export type IconProps = { size?: number; className?: string } & React.SVGProps<SVGSVGElement>;

  export function IconAgentPresetOutlineRegular(props: IconProps): React.ReactElement;
  export function IconPlusOutlineRegular(props: IconProps): React.ReactElement;
  export function IconChevronDownOutlineRegular(props: IconProps): React.ReactElement;
  export function IconSearchOutlineRegular(props: IconProps): React.ReactElement;
  export function IconCloseOutlineRegular(props: IconProps): React.ReactElement;
  export function IconEllipsisOutlineRegular(props: IconProps): React.ReactElement;
  export function IconTrashOutlineRegular(props: IconProps): React.ReactElement;
  export function IconEditOutlineRegular(props: IconProps): React.ReactElement;
  export function IconPlayOutlineRegular(props: IconProps): React.ReactElement;
  export function IconPauseOutlineRegular(props: IconProps): React.ReactElement;
  export function IconRefreshOutlineRegular(props: IconProps): React.ReactElement;
  export function IconClockOutlineRegular(props: IconProps): React.ReactElement;
  export function IconUploadOutlineRegular(props: IconProps): React.ReactElement;
  export function IconDownloadOutlineRegular(props: IconProps): React.ReactElement;
  export function IconUsersOutlineRegular(props: IconProps): React.ReactElement;
  export function IconNewChatOutlineRegular(props: IconProps): React.ReactElement;
  export function IconSparkleRegular(props: IconProps): React.ReactElement;
  export function IconLayersOutlineRegular(props: IconProps): React.ReactElement;
  export function IconRightUpOutlineRegular(props: IconProps): React.ReactElement;
  export function IconShieldOutlineRegular(props: IconProps): React.ReactElement;
}
