import type {
  Authenticated,
  Permission,
  RequestAccess,
  Target,
} from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: the enforcement point as an HTTP route asks it: the permission and the resource the route needs, decided for the request's caller. A denial is thrown as the HTTP answer it maps to, so a route that asks touches nothing it was refused. */
export type HttpEnforce = (
  permission: Permission,
  target: Target,
) => Promise<RequestAccess>;

export type ApiVariables = {
  caller: Authenticated;
  roles: string[];
  surface: string;
  enforce: HttpEnforce;
};
