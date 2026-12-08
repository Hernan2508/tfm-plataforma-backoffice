import { lazy } from "react";
import { type RouteObject } from "react-router";

const AccessLayout = lazy(() =>
  import("../../../features/auth/AccessLayout").then((module) => ({
    default: module.AccessLayout,
  })),
);
const LoginPage = lazy(() =>
  import("../../../features/auth/LoginPage").then((module) => ({
    default: module.LoginPage,
  })),
);
const PasswordResetPage = lazy(() =>
  import("../../../features/auth/PasswordResetPage").then((module) => ({
    default: module.PasswordResetPage,
  })),
);
const LinkConfirmationPage = lazy(() =>
  import("../../../features/auth/LinkConfirmationPage").then((module) => ({
    default: module.LinkConfirmationPage,
  })),
);
const CreateAccessPage = lazy(() =>
  import("../../../features/auth/CreateAccessPage").then((module) => ({
    default: module.CreateAccessPage,
  })),
);

const AccessRequestConfirmationPage = lazy(() =>
  import("../../../features/auth/AccessRequestConfirmationPage").then(
    (module) => ({ default: module.AccessRequestConfirmationPage }),
  ),
);

export const authRoutes: RouteObject[] = [
  {
    element: <AccessLayout />,
    children: [
      { path: "/login", element: <LoginPage /> },
      { path: "/password-reset", element: <PasswordResetPage /> },
      { path: "/password-reset/confirm", element: <LinkConfirmationPage /> },
      { path: "/invitations/accept", element: <LinkConfirmationPage /> },
      { path: "/create-access", element: <CreateAccessPage /> },
      {
        path: "/access-requests/confirm",
        element: <AccessRequestConfirmationPage />,
      },
    ],
  },
];
