"use client"

import { useState } from "react"
import { CopyIcon, PencilIcon, ShareIcon, TrashIcon } from "lucide-react"

import { ActionMenu } from "@components/action-menu"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@components/alert-dialog"
import { Button } from "@components/button"
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@components/dialog"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@components/context-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@components/popover"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogClose,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogTrigger,
} from "@components/responsive-dialog"
import {
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@components/sheet"
import { toast } from "@components/sonner"
import { ValidatedInput } from "@components/validated-input"
import { DemoLabel, DemoRow, PatternBlock, PatternGroup } from "../pattern-block"

function DialogDemo() {
  const [email, setEmail] = useState("")
  return (
    <DemoRow>
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="outline">Open dialog</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Invite a teammate</DialogTitle>
            <DialogDescription>
              They get an email with a link to join your organization.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <ValidatedInput
              label="Work email"
              type="email"
              autoComplete="off"
              placeholder="name@company.com"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <DialogClose asChild>
              <Button onClick={() => toast.success("Invite sent")}>Send invite</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="destructive">
            <TrashIcon />
            Delete incident
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent tone="destructive">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete INC-248?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the incident, its timeline and its postmortem for everyone. This
              cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep incident</AlertDialogCancel>
            <AlertDialogAction onClick={() => toast.success("INC-248 deleted")}>
              Delete incident
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ResponsiveDialog>
        <ResponsiveDialogTrigger asChild>
          <Button variant="outline">Responsive dialog</Button>
        </ResponsiveDialogTrigger>
        <ResponsiveDialogContent>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Rename incident</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              A dialog on desktop, a bottom sheet on phones.
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody>
            <ValidatedInput label="Title" defaultValue="Checkout latency spike" />
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            <ResponsiveDialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </ResponsiveDialogClose>
            <ResponsiveDialogClose asChild>
              <Button>Save title</Button>
            </ResponsiveDialogClose>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </DemoRow>
  )
}

function SheetDemo() {
  return (
    <DemoRow>
      <Sheet>
        <SheetTrigger asChild>
          <Button variant="outline">Side sheet</Button>
        </SheetTrigger>
        <SheetContent side="end">
          <SheetHeader>
            <SheetTitle>Incident details</SheetTitle>
            <SheetDescription>Context without leaving the list.</SheetDescription>
          </SheetHeader>
          <SheetBody>
            <p className="text-sm text-muted-foreground">
              Escape or the close button dismisses it; focus returns to the button that opened
              it.
            </p>
          </SheetBody>
          <SheetFooter>
            <SheetClose asChild>
              <Button variant="outline">Close</Button>
            </SheetClose>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <Sheet>
        <SheetTrigger asChild>
          <Button variant="outline">Bottom sheet</Button>
        </SheetTrigger>
        <SheetContent side="bottom" snapPoints={[0.5, 0.9]}>
          <SheetHeader>
            <SheetTitle>Share incident</SheetTitle>
            <SheetDescription>Drag the handle to resize; flick down to dismiss.</SheetDescription>
          </SheetHeader>
          <SheetBody>
            <p className="text-sm text-muted-foreground">
              Snaps to half height and near full height.
            </p>
          </SheetBody>
        </SheetContent>
      </Sheet>
    </DemoRow>
  )
}

function ContextMenuDemo() {
  const [severity, setSeverity] = useState("high")
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="flex h-20 select-none items-center justify-center rounded-card border border-dashed border-border-strong bg-background px-4 text-center text-sm text-muted-foreground">
          Right-click here, or long-press on a touch screen
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => void toast.info("Rename")}>
          <PencilIcon />
          Rename
          <ContextMenuShortcut>R</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void toast.success("Link copied")}>
          <CopyIcon />
          Copy link
        </ContextMenuItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger>Set severity</ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuRadioGroup value={severity} onValueChange={setSeverity}>
              <ContextMenuRadioItem value="critical">Critical</ContextMenuRadioItem>
              <ContextMenuRadioItem value="high">High</ContextMenuRadioItem>
              <ContextMenuRadioItem value="medium">Medium</ContextMenuRadioItem>
              <ContextMenuRadioItem value="low">Low</ContextMenuRadioItem>
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={() => void toast.error("Delete is a demo")}>
          <TrashIcon />
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function Overlays() {
  return (
    <PatternGroup
      id="overlays"
      title="Overlays"
      description="Anything that sits above the page: dialogs, sheets, popovers, menus."
    >
      <PatternBlock
        id="dialogs"
        title="Dialogs and confirmations"
        note="Dialogs trap focus and return it on close. Destructive confirmations name the thing and the consequence, and the cancel button says what is kept."
      >
        <DialogDemo />
      </PatternBlock>

      <PatternBlock
        id="sheets"
        title="Sheets"
        note="Side sheets keep context; bottom sheets are the touch-first form, with snap points and a drag handle."
      >
        <SheetDemo />
      </PatternBlock>

      <PatternBlock
        id="popovers-menus"
        title="Popovers and action menus"
        note="Menus keep unavailable items focusable with a reason. On touch the menu becomes a bottom sheet with 44px rows."
      >
        <DemoRow>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline">Popover</Button>
            </PopoverTrigger>
            <PopoverContent className="w-64">
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium">On-call this week</p>
                <p className="text-sm text-muted-foreground">
                  Priya Nair until Friday 18:00, then Tomás Ruiz.
                </p>
              </div>
            </PopoverContent>
          </Popover>
          <ActionMenu
            label="Actions for INC-248"
            items={[
              {
                id: "rename",
                label: "Rename",
                icon: <PencilIcon />,
                shortcut: ["R"],
                onSelect: () => void toast.info("Rename"),
              },
              {
                id: "copy",
                label: "Copy link",
                icon: <CopyIcon />,
                onSelect: () => void toast.success("Link copied"),
              },
              {
                id: "share",
                label: "Share externally",
                icon: <ShareIcon />,
                disabled: true,
                disabledReason: "Sharing is off for this organization",
                onSelect: () => {},
              },
              {
                id: "delete",
                label: "Delete",
                icon: <TrashIcon />,
                group: "danger",
                destructive: true,
                onSelect: () => void toast.error("Delete is a demo"),
              },
            ]}
          />
          <DemoLabel>The visible button is the real path; right-click is the shortcut.</DemoLabel>
        </DemoRow>
        <ContextMenuDemo />
      </PatternBlock>
    </PatternGroup>
  )
}
