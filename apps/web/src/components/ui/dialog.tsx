import { X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import type * as React from 'react';
import { cn } from '@/lib/utils';

/*
 * 弹窗（shadcn Dialog，按原型 dialog() 与 scrim() 改过默认样式，与 AlertDialog 同一套外观；K14 素材库选择器起用，合并期待办 12）：
 * 遮罩居中；白底、16 圆角、lg 阴影；标题区（内边距 18 / 20 / 0）16 / 600 标题、右侧 16 的关闭 ×；正文区（内边距 14 / 20 / 18）；
 * 底部按钮区（内边距 12 / 20、上边浅线、浅灰底，按钮靠右、间距 8）。和 AlertDialog 的区别是点遮罩可以关、内容里能放表单与选择。
 */

function Dialog(props: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        data-slot="dialog-overlay"
        className="fixed inset-0 z-50 bg-scrim data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
      />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        aria-describedby={undefined}
        className={cn(
          'fixed top-1/2 left-1/2 z-50 flex max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl bg-card text-foreground shadow-lg outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
          className,
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

/** 标题区：标题与关闭 × */
function DialogHeader({ title, className }: { title: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-start gap-3 px-5 pt-4.5', className)}>
      <DialogPrimitive.Title className="flex-1 text-16 font-semibold text-foreground">
        {title}
      </DialogPrimitive.Title>
      <DialogPrimitive.Close
        aria-label="关闭"
        className="rounded-sm text-subtle-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="size-4" />
      </DialogPrimitive.Close>
    </div>
  );
}

function DialogBody({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-3 px-5 pt-3.5 pb-4.5', className)} {...props} />;
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'flex justify-end gap-2 border-t border-border-soft bg-muted px-5 py-3',
        className,
      )}
      {...props}
    />
  );
}

/** 「取消」类按钮：包住 Button（asChild） */
function DialogClose(props: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close asChild {...props} />;
}

export { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader };
