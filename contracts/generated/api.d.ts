export interface paths {
    "/api/v1/health": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Health */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Health"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/readiness": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Readiness */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Readiness"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/bootstrap": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Bootstrap */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Bootstrap"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/session/sign-in": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["SignInStart"];
                };
            };
            responses: {
                /** @description SignInStarted */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SignInStarted"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/session/activity": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description SignInActivity */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SignInActivity"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/session/check": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description SignInChecked */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SignInChecked"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/session/sign-out": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description SignedOut */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SignedOut"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/inbox": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    q?: string;
                    archived?: "include" | "exclude";
                    offset?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description InboxList */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InboxList"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/inbox/identities": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    q?: string;
                    archived?: "include" | "exclude";
                    offset?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description CaptureList */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CaptureList"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    q?: string;
                    archived?: "include" | "exclude";
                    offset?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description CaptureList */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CaptureList"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["BatchCreate"];
                };
            };
            responses: {
                /** @description CaptureSnapshot */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CaptureSnapshot"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description CaptureSnapshot */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CaptureSnapshot"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/edits": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CaptureEdit"];
                };
            };
            responses: {
                /** @description CaptureSnapshot */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CaptureSnapshot"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/field-answers": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["FieldAnswer"];
                };
            };
            responses: {
                /** @description CaptureSnapshot */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CaptureSnapshot"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/observations": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CaptureObserve"];
                };
            };
            responses: {
                /** @description CaptureObservation */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CaptureObservation"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/catalogue/{model}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                model: "location" | "supplier" | "category" | "manufacturer" | "parameter_template" | "part";
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    q: string;
                };
                header?: never;
                path: {
                    id: string;
                    model: "location" | "supplier" | "category" | "manufacturer" | "parameter_template" | "part";
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description CatalogueSearch */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CatalogueSearch"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/catalogue/{model}/candidates": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                model: "location" | "supplier" | "category" | "manufacturer" | "parameter_template" | "part";
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    model: "location" | "supplier" | "category" | "manufacturer" | "parameter_template" | "part";
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description CatalogueCandidates */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CatalogueCandidates"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/categories/{category_pk}/mappings": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                category_pk: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    category_pk: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description CategoryMappings */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CategoryMappings"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/catalogue/{model}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                model: "location" | "supplier" | "category" | "manufacturer" | "parameter_template" | "part";
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    q: string;
                };
                header?: never;
                path: {
                    model: "location" | "supplier" | "category" | "manufacturer" | "parameter_template" | "part";
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description CatalogueSearch */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CatalogueSearch"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/catalogue/{model}/candidates": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                model: "location" | "supplier" | "category" | "manufacturer" | "parameter_template" | "part";
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    model: "location" | "supplier" | "category" | "manufacturer" | "parameter_template" | "part";
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description CatalogueCandidates */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CatalogueCandidates"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batch-defaults": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description BatchDefaults */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["BatchDefaults"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["BatchDefaultsUpdate"];
                };
            };
            responses: {
                /** @description BatchDefaults */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["BatchDefaults"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/connection-status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description ConnectionStatus */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ConnectionStatus"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/connection-status/check": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description ConnectionStatus */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ConnectionStatus"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/inventory-credential": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["InventoryCredentialReplace"];
                };
            };
            responses: {
                /** @description InventoryCredential */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InventoryCredential"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        post?: never;
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description InventoryCredential */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InventoryCredential"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/header-work": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    batch_id?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description HeaderWork */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["HeaderWork"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agent-settings": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description AgentSettings */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgentSettings"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["AgentSettingsUpdate"];
                };
            };
            responses: {
                /** @description AgentSettingsSaveResult */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgentSettingsSaveResult"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agent-sessions/{attemptId}/failures/{failureId}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                attemptId: string;
                failureId: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    /** @description The lot whose view of the session the recovery is for: the attempt's own job by default, or a lot of its group. */
                    job_id?: string;
                };
                header?: never;
                path: {
                    attemptId: string;
                    failureId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description SessionFailure */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SessionFailure"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agent-sessions/{attemptId}/raw-output": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                attemptId: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    attemptId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description RawOutputTurnList */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RawOutputTurnList"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agent-sessions/{attemptId}/raw-output/{turn}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                attemptId: string;
                turn: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    attemptId: string;
                    turn: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description RawOutputTurn */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RawOutputTurn"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agent-sessions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    /** @description The cursor of the page read last; returns the next page. */
                    before?: string;
                    filter?: "needs_attention" | "working" | "waiting" | "queued" | "done_today" | "all";
                    batch_id?: string;
                    /** @description The start of the browser's local day, for Done today. */
                    day_start?: string;
                    /** @description The end of the browser's local day, exclusive. */
                    day_end?: string;
                    /** @description Opt in to bulk-resolved batch titles, subject labels and live-lot eligibility. */
                    include_display?: "true";
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description AgentSessionList */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgentSessionList"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agents/providers/{provider}/check": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                provider: "claude" | "codex";
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    provider: "claude" | "codex";
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ProviderCheck"];
                };
            };
            responses: {
                /** @description ProviderCheckResult */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProviderCheckResult"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agents/readiness": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description AgentReadiness */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgentReadiness"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agents/provider-status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    /** @description Include version identities and API key status. */
                    credentials?: "true";
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description ProviderStatus */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProviderStatus"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agents/credentials/holds": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description CredentialHolds */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CredentialHolds"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CredentialCheck"];
                };
            };
            responses: {
                /** @description CredentialHold */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CredentialHold"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agents/credentials/holds/release": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CredentialRelease"];
                };
            };
            responses: {
                /** @description CredentialReleased */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CredentialReleased"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agents/credentials/holds/codex": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CodexHoldCommand"];
                };
            };
            responses: {
                /** @description CodexSignInCommandResult */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CodexSignInCommandResult"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agents/credentials/holds/codex/status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CodexHoldPoll"];
                };
            };
            responses: {
                /** @description CodexHoldStatus */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CodexHoldStatus"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agents/sign-in-failures": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description ProviderSignInFailures */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProviderSignInFailures"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agents/models": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description AgentModelCatalog */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgentModelCatalog"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agents/models/refresh": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["AgentModelCatalogRefresh"];
                };
            };
            responses: {
                /** @description AgentModelCatalogRefreshReceipt */
                202: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgentModelCatalogRefreshReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agents/pause": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["AgentPauseUpdate"];
                };
            };
            responses: {
                /** @description AgentPauseAll */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgentPauseAll"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/agents/instructions": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description InstructionDelivery */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InstructionDelivery"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/agents/pause": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["AgentPauseUpdate"];
                };
            };
            responses: {
                /** @description AgentPause */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AgentPause"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing-activity": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description ProcessingActivity */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProcessingActivity"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/processing": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description ProcessingSnapshot */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProcessingSnapshot"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ProcessingStart"];
                };
            };
            responses: {
                /** @description ProcessingCommandReceipt */
                202: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProcessingCommandReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/field-questions": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description FieldQuestions */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["FieldQuestions"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/flags": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description LotFlags */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["LotFlags"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/flags/{flagId}/resolution": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                flagId: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    flagId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["FlagResolution"];
                };
            };
            responses: {
                /** @description FlagResolutionReceipt */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["FlagResolutionReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/processing/images": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description ProcessingImagesReview */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProcessingImagesReview"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/processing/{jobId}/cancellation": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                jobId: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    jobId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ProcessingCancellation"];
                };
            };
            responses: {
                /** @description ProcessingCommandReceipt */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProcessingCommandReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/processing/activity": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    /** @description How many of the newest entries to return. */
                    limit?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description BatchActivity */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["BatchActivity"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/processing/{jobId}/attempts/{attemptId}/brief": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                jobId: string;
                attemptId: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    jobId: string;
                    attemptId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description SessionHistoryBrief */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SessionHistoryBrief"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/processing/{jobId}/history": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                jobId: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    /** @description The cursor of the page read last; returns the next older page. */
                    before?: string;
                    /** @description Only this session of the job; all of its sessions without it. */
                    attempt_id?: string;
                };
                header?: never;
                path: {
                    id: string;
                    jobId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description SessionHistory */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SessionHistory"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/processing/{jobId}/replacement": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                jobId: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    jobId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["SessionReplacement"];
                };
            };
            responses: {
                /** @description ProcessingCommandReceipt */
                202: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProcessingCommandReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/processing/{jobId}/inbox": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                jobId: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: {
                    receipt_only?: "true";
                    record_key?: string;
                    capture_revision?: string;
                };
                header?: never;
                path: {
                    id: string;
                    jobId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["SessionInboxSubmission"];
                };
            };
            responses: {
                /** @description SessionInboxReceipt */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SessionInboxReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/questions/{questionId}/answers": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                questionId: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    questionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ProcessingAnswer"];
                };
            };
            responses: {
                /** @description ProcessingAnswerReceipt */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ProcessingAnswerReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/match": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description BatchMatch */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["BatchMatch"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/match/questions/{questionId}/answers": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                questionId: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    questionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["MatchAnswer"];
                };
            };
            responses: {
                /** @description MatchAnswerReceipt */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MatchAnswerReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/match/answers": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["MatchBatchAnswer"];
                };
            };
            responses: {
                /** @description MatchAnswerReceipt */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MatchAnswerReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/match/checks": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["MatchCheck"];
                };
            };
            responses: {
                /** @description MatchCheckReceipt */
                202: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MatchCheckReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/match/lots/{lotId}/question": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                lotId: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    lotId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["MatchReopen"];
                };
            };
            responses: {
                /** @description MatchCheckReceipt */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MatchCheckReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/media": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    batchId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description MediaSnapshot */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MediaSnapshot"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/media/removal-impact": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    /** @description Comma-separated evidence IDs, each named once. */
                    evidence_ids: string;
                };
                header?: never;
                path: {
                    batchId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description MediaRemovalImpact */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MediaRemovalImpact"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/media/commands": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    batchId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["MediaEdit"];
                };
            };
            responses: {
                /** @description MediaSnapshot */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MediaSnapshot"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/media/datasheets": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    batchId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["MediaDatasheetFetch"];
                };
            };
            responses: {
                /** @description MediaReceipt */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MediaReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/media/originals": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header: {
                    "x-intake-media-revision": string;
                    /** @description Percent-encoded UTF-8 label, decoded and validated by the server. */
                    "x-intake-media-label": string;
                };
                path: {
                    batchId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/octet-stream": Blob;
                };
            };
            responses: {
                /** @description MediaReceipt */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MediaReceipt"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/media/versions/{resourceId}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
                resourceId: string;
            };
            cookie?: never;
        };
        /** @description Private forced download; use a browser resource URL. */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    batchId: string;
                    resourceId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Private forced download; use a browser resource URL. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/octet-stream": Blob;
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/media/previews/{resourceId}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
                resourceId: string;
            };
            cookie?: never;
        };
        /** @description Private image preview, revalidated by digest; use a browser resource URL. */
        get: {
            parameters: {
                query?: {
                    /** @description Display rendition; a size not yet rendered is served by the full page. */
                    size?: "thumb" | "card" | "view" | "full";
                };
                header?: never;
                path: {
                    batchId: string;
                    resourceId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Private image preview, revalidated by digest; use a browser resource URL. */
                200: {
                    headers: {
                        ETag?: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "image/png": Blob;
                        "image/webp": Blob;
                    };
                };
                /** @description Unchanged since the If-None-Match validator. */
                304: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/processing/sessions/{jobId}/photo-views/{attemptId}/{seq}/crop": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
                jobId: string;
                attemptId: string;
                seq: string;
            };
            cookie?: never;
        };
        /** @description A session's photo view recut from its page preview at the size delivered; use a browser resource URL. */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    batchId: string;
                    jobId: string;
                    attemptId: string;
                    seq: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A session's photo view recut from its page preview at the size delivered; use a browser resource URL. */
                200: {
                    headers: {
                        ETag?: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "image/png": Blob;
                    };
                };
                /** @description Unchanged since the If-None-Match validator. */
                304: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/processing/sessions/{jobId}/questions/{questionId}/figures/{index}/{size}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
                jobId: string;
                questionId: string;
                index: number;
                size: "view" | "thumb";
            };
            cookie?: never;
        };
        /** @description A question figure's rendered view or thumbnail (size view or thumb, index 1 to 5); use a browser resource URL. */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    batchId: string;
                    jobId: string;
                    questionId: string;
                    index: number;
                    size: "view" | "thumb";
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A question figure's rendered view or thumbnail (size view or thumb, index 1 to 5); use a browser resource URL. */
                200: {
                    headers: {
                        ETag?: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "image/webp": Blob;
                    };
                };
                /** @description Unchanged since the If-None-Match validator. */
                304: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/processing/proposals/{proposalId}/figures/{field}/{index}/{size}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
                proposalId: string;
                field: "mpn" | "manufacturer" | "quantity" | "packaging" | "date_code" | "condition";
                index: number;
                size: "view" | "thumb";
            };
            cookie?: never;
        };
        /** @description A field question figure's rendered view or thumbnail (size view or thumb), by its Examine record, field and index 1 to 5; use a browser resource URL. */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    batchId: string;
                    proposalId: string;
                    field: "mpn" | "manufacturer" | "quantity" | "packaging" | "date_code" | "condition";
                    index: number;
                    size: "view" | "thumb";
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A field question figure's rendered view or thumbnail (size view or thumb), by its Examine record, field and index 1 to 5; use a browser resource URL. */
                200: {
                    headers: {
                        ETag?: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "image/webp": Blob;
                    };
                };
                /** @description Unchanged since the If-None-Match validator. */
                304: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/processing/images/{proposalId}/crops/{index}/{size}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
                proposalId: string;
                index: number;
                size: "view" | "thumb";
            };
            cookie?: never;
        };
        /** @description The app's rendering of an Images proposal's crop recipe (size view or thumb, index 1 to 10); use a browser resource URL. */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    batchId: string;
                    proposalId: string;
                    index: number;
                    size: "view" | "thumb";
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The app's rendering of an Images proposal's crop recipe (size view or thumb, index 1 to 10); use a browser resource URL. */
                200: {
                    headers: {
                        ETag?: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "image/webp": Blob;
                    };
                };
                /** @description Unchanged since the If-None-Match validator. */
                304: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{batchId}/media/observations/{resourceId}/crop": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                batchId: string;
                resourceId: string;
            };
            cookie?: never;
        };
        /** @description An observation's region, cut at full resolution and sized; use a browser resource URL. */
        get: {
            parameters: {
                query?: {
                    /** @description Display rendition; a size not yet rendered is served by the full page. */
                    size?: "thumb" | "card" | "view" | "full";
                    /** @description Region revision; a revision other than the current region is refused. */
                    rev?: string;
                };
                header?: never;
                path: {
                    batchId: string;
                    resourceId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description An observation's region, cut at full resolution and sized; use a browser resource URL. */
                200: {
                    headers: {
                        ETag?: string;
                        [name: string]: unknown;
                    };
                    content: {
                        "image/png": Blob;
                        "image/webp": Blob;
                    };
                };
                /** @description Unchanged since the If-None-Match validator. */
                304: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/activity": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description ManualActivity */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualActivity"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/manual": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description ManualWorkspace */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualWorkspace"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/lots/{lot_id}/bought-as": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                lot_id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    lot_id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description LotBoughtAs */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["LotBoughtAs"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/reviews": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ManualScope"];
                };
            };
            responses: {
                /** @description ManualReviewResult */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualReviewResult"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/preparations": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ManualPrepareScope"];
                };
            };
            responses: {
                /** @description ManualPreparationResult */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualPreparationResult"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/preparations/{id}/approvals": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["Approval"];
                };
            };
            responses: {
                /** @description ManualAccepted */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualAccepted"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/preparation-issue-pages/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description PreparationIssuePage */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PreparationIssuePage"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/preparations/{id}/tree": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description PreparationTree */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PreparationTree"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/runs/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description ManualRun */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualRun"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/runs/{id}/start": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ManualRunCommand"];
                };
            };
            responses: {
                /** @description ManualAccepted */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualAccepted"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/runs/{id}/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ManualRunCommand"];
                };
            };
            responses: {
                /** @description ManualAccepted */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualAccepted"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/runs/{id}/recover": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ManualRecoveryCommand"];
                };
            };
            responses: {
                /** @description ManualAccepted */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualAccepted"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/runs/{id}/hand-record": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["HandRecordCommand"];
                };
            };
            responses: {
                /** @description ManualAccepted */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualAccepted"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/runs/{id}/attach-record-files": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ManualRunCommand"];
                };
            };
            responses: {
                /** @description ManualAccepted */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualAccepted"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/runs/{id}/stop-record-files": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ManualRunCommand"];
                };
            };
            responses: {
                /** @description ManualAccepted */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ManualAccepted"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/operator-review": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description OperatorReview */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["OperatorReview"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/attention": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description BatchAttention */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["BatchAttention"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/records": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description BatchRecords */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["BatchRecords"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/records/existing": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description RecordExistingValues */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RecordExistingValues"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/records/existing/lookup": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RecordExistingLookupRequest"];
                };
            };
            responses: {
                /** @description RecordExistingValues */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RecordExistingValues"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/records/existing/parts/{part_pk}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
                part_pk: string;
            };
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    part_pk: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description ExistingPartHoldings */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ExistingPartHoldings"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/issue-dispositions": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["IssueDisposition"];
                };
            };
            responses: {
                /** @description OperatorReview */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["OperatorReview"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/bulk-edits": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["BulkEdit"];
                };
            };
            responses: {
                /** @description BulkEditResult */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["BulkEditResult"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/restructures": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["Restructure"];
                };
            };
            responses: {
                /** @description RestructureResult */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RestructureResult"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/batches/{id}/instructions": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["InstructionEdit"];
                };
            };
            responses: {
                /** @description OperatorReview */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["OperatorReview"];
                    };
                };
                /** @description ErrorDto */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                412: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
                /** @description ErrorDto */
                default: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ErrorDto"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        BatchCreate: {
            title: string;
            note: string;
        };
        LotCreate: {
            /** Format: int64 */
            expected_batch_revision: string;
            label: string;
            note: string;
            part_subject_id: string | null;
        };
        PartSelection: {
            /** Format: int64 */
            expected_revision: string;
            choice: {
                target_context_id: string;
                /** @constant */
                model: "part";
                /** Format: int64 */
                pk: string;
                observation_id: string;
            };
        };
        LotSelection: {
            /** Format: int64 */
            expected_revision: string;
            quantity?: {
                /** @constant */
                mode: "inherit";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string;
            };
            location?: {
                /** @constant */
                mode: "inherit";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: {
                    target_context_id: string;
                    /** @constant */
                    model: "location";
                    /** Format: int64 */
                    pk: string;
                    observation_id: string;
                };
            };
        };
        Preparation: {
            /** Format: int64 */
            expected_batch_revision: string;
            selected_lot_ids: string[];
        };
        Approval: {
            preparation_id: string;
            expected_plan_sha256: string;
            expected_review_fingerprint: string;
            selected_lot_ids: string[];
            /** Format: int64 */
            expected_target_revision: string;
        };
        Cancellation: {
            /** Format: int64 */
            expected_run_revision: string;
        };
        RunSnapshot: {
            run_id: string;
            /** Format: int64 */
            revision: string;
            state: "queued" | "running" | "stopping" | "settled_complete" | "settled_incomplete" | "recovery_required";
            effect_certainty: "none" | "confirmed" | "unknown" | "mixed";
            confirmed_stock_ids: string[];
            cursor: components["schemas"]["LiveCursor"];
        };
        WorkerEnvelope: {
            /** @constant */
            schema_version: "bench-intake-worker/1";
            command_id: string;
            attempt_id: string;
            input_sha256: string;
            handler_version: string;
            /** Format: int64 */
            sequence: string;
            /** @constant */
            kind: "progress";
            payload: {
                /** @constant */
                state: "running";
            };
        } | {
            /** @constant */
            schema_version: "bench-intake-worker/1";
            command_id: string;
            attempt_id: string;
            input_sha256: string;
            handler_version: string;
            /** Format: int64 */
            sequence: string;
            /** @constant */
            kind: "terminal";
            payload: {
                state: "interrupted" | "completed";
            };
        };
        ErrorDto: {
            code: string;
            message: string;
            recovery: "refresh" | "wait" | "review" | "none";
            correlation_id: string;
            problems?: {
                field: string;
                code: "no_provider" | "provider_off" | "invalid_model" | "invalid_text" | "missing_credential" | "expired_hold" | "invalid_hold";
            }[];
            step_id?: string;
            questions?: components["schemas"]["FieldQuestion"][];
            companies?: {
                /** Format: int64 */
                pk: string;
                name: string;
            }[];
            fields?: string[];
        };
        Health: {
            /** @constant */
            status: "ok";
            /** @constant */
            api_version: "bench-intake-app/1";
        };
        Bootstrap: {
            /** @constant */
            mode: "development-key";
            /** @constant */
            banner: "Single-operator development mode — not a verified human session";
            status: "configured" | "setup_required";
            /** @constant */
            permission_gate: "not_checked";
            actor_id: string;
            target_id: string;
            target_context_id: string;
            /** @constant */
            mutation_enabled: false;
            media_enabled?: boolean;
            csrf_token: string | null;
            history_id?: string;
        } | {
            /** @constant */
            mode: "inventree-login";
            status: "setup_required" | "sign_in_required" | "access_unverified" | "access_denied" | "configured";
            missing_permissions: string[];
            actor_id: string;
            target_id: string;
            target_context_id: string;
            /** @constant */
            mutation_enabled: false;
            media_enabled?: boolean;
            csrf_token: string | null;
            history_id?: string;
        };
        SignInStart: {
            return_path: string;
        };
        SignInStarted: {
            authorization_url: string;
        };
        SignInActivity: {
            /** @constant */
            status: "active";
        };
        SignInChecked: {
            /** @constant */
            status: "checked";
        };
        SignedOut: {
            /** @constant */
            status: "signed_out";
        };
        CaptureSettingsIntent: {
            supplier: {
                absent: boolean;
                selection: {
                    /** @constant */
                    mode: "unset";
                } | {
                    /** @constant */
                    mode: "existing";
                    reference: {
                        observation_id: string;
                        target_context_id: string;
                        /** @constant */
                        model: "company";
                        /** Format: int64 */
                        pk: string;
                    };
                } | {
                    /** @constant */
                    mode: "draft";
                    draft_id: string;
                };
            };
            order: {
                reference: {
                    /** @constant */
                    mode: "auto";
                } | {
                    /** @constant */
                    mode: "none";
                } | {
                    /** @constant */
                    mode: "manual";
                    value: string;
                };
                purchase_date: {
                    /** @constant */
                    mode: "auto";
                } | {
                    /** @constant */
                    mode: "none";
                } | {
                    /** @constant */
                    mode: "manual";
                    value: string;
                };
            };
            shared_tags: {
                manual: string[];
                auto: boolean;
            };
            purchase_order?: components["schemas"]["CapturePurchaseOrder"];
        };
        CaptureSettingsIntentRecord: {
            value: components["schemas"]["CaptureSettingsIntent"];
            default_location_draft: string | null;
            /** Format: int64 */
            version: string;
            actor_id: string;
            created_at: string;
        };
        CaptureSettingNoteRecord: {
            scope: "batch" | "order";
            text: string | null;
            /** Format: int64 */
            version: string;
            actor_id: string;
            created_at: string;
        };
        CaptureReferenceDraft: {
            draft_id: string;
            /** @constant */
            kind: "location";
            value: {
                name: string;
                description: string;
                parent: null | {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "location";
                    /** Format: int64 */
                    pk: string;
                };
            };
        } | {
            draft_id: string;
            /** @constant */
            kind: "company";
            value: {
                name: string;
                description: string;
                also_manufacturer: boolean;
                logo: null | {
                    evidence_id: string;
                    version_id: string;
                };
            };
        };
        CaptureReferenceDraftRecord: {
            draft_id: string;
            /** @constant */
            kind: "location";
            value: {
                name: string;
                description: string;
                parent: null | {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "location";
                    /** Format: int64 */
                    pk: string;
                };
            };
            /** Format: int64 */
            version: string;
            actor_id: string;
            created_at: string;
        } | {
            draft_id: string;
            /** @constant */
            kind: "company";
            value: {
                name: string;
                description: string;
                also_manufacturer: boolean;
                logo: null | {
                    evidence_id: string;
                    version_id: string;
                };
            };
            /** Format: int64 */
            version: string;
            actor_id: string;
            created_at: string;
        };
        CaptureDefaultLocationSetting: {
            /** @constant */
            mode: "unset";
        } | {
            /** @constant */
            mode: "unknown";
        } | {
            /** @constant */
            mode: "clear";
        } | {
            /** @constant */
            mode: "set";
            value: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "location";
                /** Format: int64 */
                pk: string;
            };
        } | {
            /** @constant */
            mode: "draft";
            draft_id: string;
        };
        StockPackaging: {
            kind: string;
            seal?: "sealed" | "unsealed" | "resealed" | "opened" | "partially opened" | "damaged";
        };
        StockPrice: {
            amount: string;
            currency?: string;
        };
        CaptureLotStock: {
            batch?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string;
            } | {
                /** @constant */
                mode: "inherit";
            };
            tags?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string[];
            } | {
                /** @constant */
                mode: "inherit";
            };
            packaging?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: components["schemas"]["StockPackaging"];
            } | {
                /** @constant */
                mode: "inherit";
            };
            condition?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: "ok" | "unopened" | "attention" | "damaged" | "quarantined";
            } | {
                /** @constant */
                mode: "inherit";
            };
            notes?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string;
            } | {
                /** @constant */
                mode: "inherit";
            };
            price?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: components["schemas"]["StockPrice"];
            } | {
                /** @constant */
                mode: "inherit";
            };
            approximate?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                /** @constant */
                value: true;
            } | {
                /** @constant */
                mode: "inherit";
            };
        };
        CaptureLotStockEdit: {
            batch?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string;
            } | {
                /** @constant */
                mode: "inherit";
            };
            tags?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string[];
            } | {
                /** @constant */
                mode: "inherit";
            };
            packaging?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: components["schemas"]["StockPackaging"];
            } | {
                /** @constant */
                mode: "inherit";
            };
            condition?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: "ok" | "unopened" | "attention" | "damaged" | "quarantined";
            } | {
                /** @constant */
                mode: "inherit";
            };
            notes?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string;
            } | {
                /** @constant */
                mode: "inherit";
            };
            price?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: components["schemas"]["StockPrice"];
            } | {
                /** @constant */
                mode: "inherit";
            };
            approximate?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                /** @constant */
                value: true;
            } | {
                /** @constant */
                mode: "inherit";
            };
            add_tags?: string[];
            base: components["schemas"]["CaptureLotStock"];
        };
        CaptureStockDefaults: {
            batch?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string;
            };
            tags?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string[];
            };
            packaging?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: components["schemas"]["StockPackaging"];
            };
            currency?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string;
            };
        };
        CaptureStockDefaultsEdit: {
            batch?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string;
            };
            tags?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string[];
            };
            packaging?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: components["schemas"]["StockPackaging"];
            };
            currency?: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string;
            };
            base: components["schemas"]["CaptureStockDefaults"];
        };
        CaptureStockDetails: {
            defaults: components["schemas"]["CaptureStockDefaults"];
            lots: {
                lot_id: string;
                batch?: {
                    /** @constant */
                    mode: "unset";
                } | {
                    /** @constant */
                    mode: "unknown";
                } | {
                    /** @constant */
                    mode: "clear";
                } | {
                    /** @constant */
                    mode: "set";
                    value: string;
                } | {
                    /** @constant */
                    mode: "inherit";
                };
                tags?: {
                    /** @constant */
                    mode: "unset";
                } | {
                    /** @constant */
                    mode: "unknown";
                } | {
                    /** @constant */
                    mode: "clear";
                } | {
                    /** @constant */
                    mode: "set";
                    value: string[];
                } | {
                    /** @constant */
                    mode: "inherit";
                };
                packaging?: {
                    /** @constant */
                    mode: "unset";
                } | {
                    /** @constant */
                    mode: "unknown";
                } | {
                    /** @constant */
                    mode: "clear";
                } | {
                    /** @constant */
                    mode: "set";
                    value: components["schemas"]["StockPackaging"];
                } | {
                    /** @constant */
                    mode: "inherit";
                };
                condition?: {
                    /** @constant */
                    mode: "unset";
                } | {
                    /** @constant */
                    mode: "unknown";
                } | {
                    /** @constant */
                    mode: "clear";
                } | {
                    /** @constant */
                    mode: "set";
                    value: "ok" | "unopened" | "attention" | "damaged" | "quarantined";
                } | {
                    /** @constant */
                    mode: "inherit";
                };
                notes?: {
                    /** @constant */
                    mode: "unset";
                } | {
                    /** @constant */
                    mode: "unknown";
                } | {
                    /** @constant */
                    mode: "clear";
                } | {
                    /** @constant */
                    mode: "set";
                    value: string;
                } | {
                    /** @constant */
                    mode: "inherit";
                };
                price?: {
                    /** @constant */
                    mode: "unset";
                } | {
                    /** @constant */
                    mode: "unknown";
                } | {
                    /** @constant */
                    mode: "clear";
                } | {
                    /** @constant */
                    mode: "set";
                    value: components["schemas"]["StockPrice"];
                } | {
                    /** @constant */
                    mode: "inherit";
                };
                approximate?: {
                    /** @constant */
                    mode: "unset";
                } | {
                    /** @constant */
                    mode: "unknown";
                } | {
                    /** @constant */
                    mode: "clear";
                } | {
                    /** @constant */
                    mode: "set";
                    /** @constant */
                    value: true;
                } | {
                    /** @constant */
                    mode: "inherit";
                };
            }[];
        };
        CatalogueDraft: {
            draft_id: string;
            /** @constant */
            kind: "category";
            value: {
                name: string;
                parent: null | ({
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category";
                });
            };
        } | {
            draft_id: string;
            /** @constant */
            kind: "parameter_template";
            value: {
                name: string;
                units: null | string;
                choices: string[];
                checkbox: boolean;
            };
        } | {
            draft_id: string;
            /** @constant */
            kind: "category_parameter";
            value: {
                category: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category";
                };
                template: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "parameter_template";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "parameter_template";
                };
            };
        } | {
            draft_id: string;
            /** @constant */
            kind: "manufacturer";
            value: {
                name: string;
            };
        };
        CaptureCatalogueDraftRecord: {
            draft_id: string;
            /** @constant */
            kind: "category";
            value: {
                name: string;
                parent: null | ({
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category";
                });
            };
            /** Format: int64 */
            version: string;
            actor_id: string;
            created_at: string;
        } | {
            draft_id: string;
            /** @constant */
            kind: "parameter_template";
            value: {
                name: string;
                units: null | string;
                choices: string[];
                checkbox: boolean;
            };
            /** Format: int64 */
            version: string;
            actor_id: string;
            created_at: string;
        } | {
            draft_id: string;
            /** @constant */
            kind: "category_parameter";
            value: {
                category: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category";
                };
                template: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "parameter_template";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "parameter_template";
                };
            };
            /** Format: int64 */
            version: string;
            actor_id: string;
            created_at: string;
        } | {
            draft_id: string;
            /** @constant */
            kind: "manufacturer";
            value: {
                name: string;
            };
            /** Format: int64 */
            version: string;
            actor_id: string;
            created_at: string;
        };
        CatalogueDraftUpdate: {
            /** @constant */
            kind: "category";
            set: {
                name?: string;
                parent?: null | ({
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category";
                });
            };
            base: {
                name?: string;
                parent?: null | ({
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category";
                });
            };
        } | {
            /** @constant */
            kind: "parameter_template";
            set: {
                name?: string;
                units?: null | string;
                choices?: string[];
                checkbox?: boolean;
            };
            base: {
                name?: string;
                units?: null | string;
                choices?: string[];
                checkbox?: boolean;
            };
        } | {
            /** @constant */
            kind: "manufacturer";
            set: {
                name?: string;
            };
            base: {
                name?: string;
            };
        };
        CapturePartSpec: {
            name: string;
            description?: string;
            category: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "category";
                /** Format: int64 */
                pk: string;
            } | {
                draft_id: string;
                /** @constant */
                kind: "category";
            };
            parameters: {
                template: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "parameter_template";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "parameter_template";
                };
                category_mapping: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category_parameter";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category_parameter";
                };
                value: string;
            }[];
            manufacturer: null | {
                company: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "company";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "manufacturer";
                };
                mpn: string;
            };
            supplier: null | {
                company: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "company";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "company";
                };
                sku: string;
            };
            tags: string[];
        };
        CaptureListQuery: {
            q?: string;
            archived?: "include" | "exclude";
            offset?: string;
        };
        InboxWorkflow: {
            lots: number;
            ready: number;
            needs_review: number;
            blocked: number;
            approved: number;
            open_questions: number;
            active_jobs: number;
            latest_round: null | {
                run_id: string;
                /** Format: int64 */
                round_number: string;
                state: string;
                confirmed_stock: number;
                round_need?: "queue" | "recover" | "check" | "not_made";
            };
            thumbnail: null | {
                preview_id: string;
                label: string;
                width: number;
                height: number;
                sizes: {
                    size: "thumb" | "card" | "view" | "full";
                    width: number;
                    height: number;
                }[];
            };
            steps?: {
                examine: {
                    jobs: number;
                    ready: number;
                    running: number;
                };
                research: {
                    jobs: number;
                    ready: number;
                    running: number;
                };
                images: {
                    jobs: number;
                    ready: number;
                    running: number;
                };
            };
            evidence?: {
                photos: number;
                documents: number;
                other: number;
            };
            possible_duplicates: number;
        };
        InboxList: {
            batches: {
                id: string;
                source_id: string;
                title: string;
                /** Format: int64 */
                revision: string;
                archived: boolean;
                updated_at: string;
                workflow: components["schemas"]["InboxWorkflow"] | null;
            }[];
            truncated: boolean;
        };
        CaptureRef: {
            observation_id: string;
            target_context_id: string;
            model: "part" | "location";
            /** Format: int64 */
            pk: string;
        };
        CaptureQuantity: {
            /** @constant */
            mode: "unset";
        } | {
            /** @constant */
            mode: "unknown";
        } | {
            /** @constant */
            mode: "clear";
        } | {
            /** @constant */
            mode: "set";
            value: string;
        } | {
            /** @constant */
            mode: "inherit";
        };
        CaptureLocation: {
            /** @constant */
            mode: "unset";
        } | {
            /** @constant */
            mode: "unknown";
        } | {
            /** @constant */
            mode: "clear";
        } | {
            /** @constant */
            mode: "set";
            value: components["schemas"]["CaptureRef"];
        } | {
            /** @constant */
            mode: "inherit";
        };
        CaptureAssignedLocation: {
            /** @constant */
            mode: "clear";
        } | {
            /** @constant */
            mode: "set";
            value: components["schemas"]["CaptureRef"];
        };
        CaptureAssignedLocationChange: {
            /** @constant */
            mode: "unset";
        } | {
            /** @constant */
            mode: "clear";
        } | {
            /** @constant */
            mode: "set";
            value: components["schemas"]["CaptureRef"];
        };
        CaptureGroupLocation: {
            group_id: string;
            /** Format: int64 */
            version: string;
            location: components["schemas"]["CaptureAssignedLocation"];
        };
        CapturePartChoice: {
            /** @constant */
            mode: "unset";
        } | {
            /** @constant */
            mode: "unknown";
        } | {
            /** @constant */
            mode: "clear";
        } | {
            /** @constant */
            mode: "set";
            value: components["schemas"]["CaptureRef"];
        } | {
            /** @constant */
            mode: "create";
            spec: components["schemas"]["CapturePartSpec"];
        };
        CaptureDefaults: {
            location: components["schemas"]["CaptureLocation"];
        };
        CaptureContext: {
            supplier: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "company";
                    /** Format: int64 */
                    pk: string;
                };
            };
            purchase_date: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string;
            };
            tags: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string[];
            };
        };
        CaptureLotContext: {
            supplier: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "company";
                    /** Format: int64 */
                    pk: string;
                };
            } | {
                /** @constant */
                mode: "inherit";
            };
            purchase_date: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string;
            } | {
                /** @constant */
                mode: "inherit";
            };
            tags: {
                /** @constant */
                mode: "unset";
            } | {
                /** @constant */
                mode: "unknown";
            } | {
                /** @constant */
                mode: "clear";
            } | {
                /** @constant */
                mode: "set";
                value: string[];
            } | {
                /** @constant */
                mode: "inherit";
            };
        };
        CaptureContextRecord: {
            id: string;
            subject_id: string | null;
            /** Format: int64 */
            version: string;
            value: components["schemas"]["CaptureLotContext"];
            actor_id: string;
            created_at: string;
        };
        CaptureEdit: {
            /** Format: int64 */
            expected_revision: string;
            field_basis?: {
                lot_id: string;
                basis: string;
                manufacturer_name: string | null;
            };
            /** @constant */
            confirms_proposed?: true;
            change: {
                /** @constant */
                kind: "batch";
                title?: string;
                archived?: boolean;
            } | {
                /** @constant */
                kind: "add_part";
                label: string;
            } | {
                /** @constant */
                kind: "add_lot";
                label: string;
                note: string;
                part_subject_id: string | null;
            } | {
                /** @constant */
                kind: "lot";
                id: string;
                label?: string;
                part_subject_id?: string | null;
                context?: components["schemas"]["CaptureLotContext"];
                quantity?: components["schemas"]["CaptureQuantity"];
                location?: components["schemas"]["CaptureLocation"];
                stock?: components["schemas"]["CaptureLotStockEdit"];
            } | {
                /** @constant */
                kind: "lot_exclusion";
                lot_id: string;
                reason: string | null;
            } | {
                /** @constant */
                kind: "part";
                id: string;
                label?: string;
                choice?: components["schemas"]["CapturePartChoice"];
                location?: components["schemas"]["CaptureAssignedLocationChange"];
            } | {
                /** @constant */
                kind: "group_location";
                group_id: string;
                location: components["schemas"]["CaptureAssignedLocationChange"];
            } | {
                /** @constant */
                kind: "note";
                subject_id: string | null;
                text: string;
            } | {
                /** @constant */
                kind: "batch_settings";
                settings: {
                    title?: {
                        base: string;
                        value: string;
                    };
                    default_location?: {
                        base: components["schemas"]["CaptureDefaultLocationSetting"];
                        value: components["schemas"]["CaptureDefaultLocationSetting"];
                    };
                    supplier?: {
                        base: {
                            absent: boolean;
                            selection: {
                                /** @constant */
                                mode: "unset";
                            } | {
                                /** @constant */
                                mode: "existing";
                                reference: {
                                    observation_id: string;
                                    target_context_id: string;
                                    /** @constant */
                                    model: "company";
                                    /** Format: int64 */
                                    pk: string;
                                };
                            } | {
                                /** @constant */
                                mode: "draft";
                                draft_id: string;
                            };
                        };
                        value: {
                            absent: boolean;
                            selection: {
                                /** @constant */
                                mode: "unset";
                            } | {
                                /** @constant */
                                mode: "existing";
                                reference: {
                                    observation_id: string;
                                    target_context_id: string;
                                    /** @constant */
                                    model: "company";
                                    /** Format: int64 */
                                    pk: string;
                                };
                            } | {
                                /** @constant */
                                mode: "draft";
                                draft_id: string;
                            };
                        };
                    };
                    order_number?: {
                        base: {
                            /** @constant */
                            mode: "auto";
                        } | {
                            /** @constant */
                            mode: "none";
                        } | {
                            /** @constant */
                            mode: "manual";
                            value: string;
                        };
                        value: {
                            /** @constant */
                            mode: "auto";
                        } | {
                            /** @constant */
                            mode: "none";
                        } | {
                            /** @constant */
                            mode: "manual";
                            value: string;
                        };
                    };
                    purchase_date?: {
                        base: {
                            /** @constant */
                            mode: "auto";
                        } | {
                            /** @constant */
                            mode: "none";
                        } | {
                            /** @constant */
                            mode: "manual";
                            value: string;
                        };
                        value: {
                            /** @constant */
                            mode: "auto";
                        } | {
                            /** @constant */
                            mode: "none";
                        } | {
                            /** @constant */
                            mode: "manual";
                            value: string;
                        };
                    };
                    shared_tags?: {
                        base: string[];
                        value: string[];
                    };
                    auto_tags?: {
                        base: boolean;
                        value: boolean;
                    };
                    purchase_order?: {
                        base: components["schemas"]["CapturePurchaseOrder"] | null;
                        value: components["schemas"]["CapturePurchaseOrder"] | null;
                    };
                    batch_note?: {
                        base: string | null;
                        value: string | null;
                    };
                    order_note?: {
                        base: string | null;
                        value: string | null;
                    };
                };
                drafts: ({
                    draft_id: string;
                    /** @constant */
                    kind: "location";
                    value: {
                        name: string;
                        description: string;
                        parent: null | {
                            observation_id: string;
                            target_context_id: string;
                            /** @constant */
                            model: "location";
                            /** Format: int64 */
                            pk: string;
                        };
                    } | null;
                    base: {
                        name: string;
                        description: string;
                        parent: null | {
                            observation_id: string;
                            target_context_id: string;
                            /** @constant */
                            model: "location";
                            /** Format: int64 */
                            pk: string;
                        };
                    } | null;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "company";
                    value: {
                        name: string;
                        description: string;
                        also_manufacturer: boolean;
                        logo: null | {
                            evidence_id: string;
                            version_id: string;
                        };
                    } | null;
                    base: {
                        name: string;
                        description: string;
                        also_manufacturer: boolean;
                        logo: null | {
                            evidence_id: string;
                            version_id: string;
                        };
                    } | null;
                })[];
                stock_defaults?: components["schemas"]["CaptureStockDefaultsEdit"];
            } | components["schemas"]["RecordChange"] | {
                /** @constant */
                kind: "catalogue_draft";
                /** @constant */
                op: "create";
                drafts: components["schemas"]["CatalogueDraft"][];
                then?: components["schemas"]["RecordChange"];
            } | {
                /** @constant */
                kind: "catalogue_draft";
                /** @constant */
                op: "update";
                draft_id: string;
                update: components["schemas"]["CatalogueDraftUpdate"];
            } | {
                /** @constant */
                kind: "catalogue_draft";
                /** @constant */
                op: "retire";
                draft_id: string;
                /** Format: int64 */
                base: string;
            } | {
                /** @constant */
                kind: "start_part";
                label: string;
                spec: components["schemas"]["CapturePartSpec"];
                lot_ids: string[];
            } | {
                /** @constant */
                kind: "confirm_fill";
                lot_id: string;
                /** Format: int64 */
                part_pk: string;
                /** Format: int64 */
                template_pk: string;
                value: string | null;
                source: {
                    /** @constant */
                    kind: "proposal";
                    proposal_id: string;
                } | {
                    /** @constant */
                    kind: "operator";
                };
                base?: string | null;
                expected?: {
                    /** Format: int64 */
                    row_pk: string;
                    data: string;
                };
            } | {
                /** @constant */
                kind: "confirm_company_part";
                lot_id: string;
                /** Format: int64 */
                part_pk: string;
                role: "manufacturer" | "supplier";
                choice: {
                    company: {
                        observation_id: string;
                        target_context_id: string;
                        /** @constant */
                        model: "company";
                        /** Format: int64 */
                        pk: string;
                    } | {
                        draft_id: string;
                        /** @constant */
                        kind: "manufacturer";
                    } | {
                        draft_id: string;
                        /** @constant */
                        kind: "company";
                    };
                    number: string;
                } | null;
                company_name?: string;
                base?: {
                    company: {
                        observation_id: string;
                        target_context_id: string;
                        /** @constant */
                        model: "company";
                        /** Format: int64 */
                        pk: string;
                    } | {
                        draft_id: string;
                        /** @constant */
                        kind: "manufacturer";
                    } | {
                        draft_id: string;
                        /** @constant */
                        kind: "company";
                    };
                    number: string;
                } | null;
            } | {
                /** @constant */
                kind: "confirm_location";
                lot_id: string;
                /** Format: int64 */
                part_pk: string;
                location: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "location";
                    /** Format: int64 */
                    pk: string;
                };
            } | {
                /** @constant */
                kind: "choose_bought_as";
                lot_id: string;
                basis: components["schemas"]["BoughtAsBasis"];
                choice: components["schemas"]["BoughtAs"] | null;
                base: components["schemas"]["BoughtAs"] | null;
            } | {
                /** @constant */
                kind: "observation";
                evidence_version_id: string;
                page?: number;
                region: components["schemas"]["EvidenceRegion"];
                readings?: {
                    markings: string[];
                    text?: string;
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                };
                visible_count?: number | null;
                lot_id?: string | null;
            } | {
                /** @constant */
                kind: "observation";
                observation_id: string;
                evidence_version_id: string;
                page?: number;
                region: components["schemas"]["EvidenceRegion"];
                readings?: {
                    markings: string[];
                    text?: string;
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                };
                visible_count?: number | null;
            } | {
                /** @constant */
                kind: "observation_same_item";
                observation_id: string;
                same_as: string | null;
                shown: {
                    lot_id: string | null;
                    group: string[];
                };
                same_as_shown: {
                    lot_id: string | null;
                    group: string[];
                } | null;
            } | {
                /** @constant */
                kind: "observation_move";
                observation_id: string;
                lot_id: string | null;
                shown: {
                    lot_id: string | null;
                    group: string[];
                };
            } | {
                /** @constant */
                kind: "observation_suggestion";
                observation_id: string;
                lot_id: string;
                /** @constant */
                decision: "accept";
                shown: {
                    lot_id: string | null;
                    group: string[];
                };
            } | {
                /** @constant */
                kind: "observation_suggestion";
                observation_id: string;
                /** @constant */
                decision: "accept";
            } | {
                /** @constant */
                kind: "observation_suggestion";
                observation_id: string;
                lot_id?: string;
                /** @constant */
                decision: "dismiss";
            };
        };
        CaptureObserve: {
            model: components["schemas"]["InventoryModel"];
            /** Format: int64 */
            pk: string;
            target_context_id?: string;
        };
        CaptureObservation: {
            id: string;
            model: components["schemas"]["InventoryModel"];
            mapping?: components["schemas"]["InventoryMapping"];
            /** Format: int64 */
            pk: string;
            target_context_id: string;
            label: string;
            path?: string;
            structural?: boolean;
            observed_at: string;
        };
        CaptureSummary: {
            id: string;
            source_id: string;
            title: string;
            /** Format: int64 */
            revision: string;
            archived: boolean;
            updated_at: string;
        };
        CaptureList: {
            batches: components["schemas"]["CaptureSummary"][];
            truncated: boolean;
        };
        CaptureSnapshot: {
            id: string;
            source_id: string;
            title: string;
            /** Format: int64 */
            revision: string;
            archived: boolean;
            updated_at: string;
            actor_id: string;
            target_context_id: string;
            defaults: components["schemas"]["CaptureDefaults"];
            context: components["schemas"]["CaptureContextRecord"][];
            settings_intent: components["schemas"]["CaptureSettingsIntentRecord"] | null;
            setting_notes: components["schemas"]["CaptureSettingNoteRecord"][];
            reference_drafts: components["schemas"]["CaptureReferenceDraftRecord"][];
            catalogue_drafts: components["schemas"]["CaptureCatalogueDraftRecord"][];
            creation_notices: components["schemas"]["CaptureCreationNotice"][];
            parts: {
                id: string;
                label: string;
                /** Format: int64 */
                revision: string;
                choice: components["schemas"]["CapturePartChoice"];
                location?: components["schemas"]["CaptureAssignedLocation"];
            }[];
            group_locations: components["schemas"]["CaptureGroupLocation"][];
            lots: {
                id: string;
                label: string;
                /** Format: int64 */
                revision: string;
                contribution_key: string;
                part_subject_id: string | null;
                quantity: components["schemas"]["CaptureQuantity"];
                location: components["schemas"]["CaptureLocation"];
                retired: boolean;
                origin: "operator" | "agent";
                agent_session_id: string | null;
                operator_edited: boolean;
                reexamine: boolean;
                excluded?: {
                    reason: string;
                    at: string;
                };
                formed_at: string;
                estimated_quantity?: string;
                quantity_basis?: string;
                evidence_observation_ids: string[];
                observation_set_version: string | null;
            }[];
            stock: components["schemas"]["CaptureStockDetails"];
            evidence_observations: components["schemas"]["CaptureEvidenceObservation"][];
            notes: {
                id: string;
                subject_id: string | null;
                text: string;
                actor_id: string;
                created_at: string;
                /** @constant */
                producer: "human";
            }[];
            observations: components["schemas"]["CaptureObservation"][];
            cursor: components["schemas"]["LiveCursor"];
        };
        RecordRef: {
            /** @constant */
            kind: "company";
            role: "manufacturer" | "supplier";
            /** Format: int64 */
            pk: string;
        } | {
            /** @constant */
            kind: "parameter_template";
            /** Format: int64 */
            pk: string;
        } | {
            /** @constant */
            kind: "part";
            part_subject_id: string;
        } | {
            kind: "manufacturer_part" | "supplier_part";
            part_subject_id: string;
        } | {
            /** @constant */
            kind: "parameter";
            part_subject_id: string;
            /** Format: int64 */
            template_pk: string;
        } | {
            /** @constant */
            kind: "parameter";
            part_subject_id: string;
            template_draft_id: string;
        };
        RecordOperation: {
            /** @constant */
            op: "map_to_existing";
            reference: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "company";
                /** Format: int64 */
                pk: string;
            };
            base_parts?: string[];
        } | {
            /** @constant */
            op: "map_template";
            template: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "parameter_template";
                /** Format: int64 */
                pk: string;
            };
            category_mappings: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "category_parameter";
                /** Format: int64 */
                pk: string;
            }[];
            exclude_parts: string[];
            base_parts?: string[];
        } | {
            /** @constant */
            op: "set_category";
            reference: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "category";
                /** Format: int64 */
                pk: string;
            } | {
                draft_id: string;
                /** @constant */
                kind: "category";
            };
            parameter_mappings: ({
                /** Format: int64 */
                template_pk: string;
                category_mapping: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category_parameter";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category_parameter";
                };
            } | {
                template_draft_id: string;
                category_mapping: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category_parameter";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category_parameter";
                };
            })[];
            drop_parameters: string[];
            drop_draft_parameters?: string[];
            base?: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "category";
                /** Format: int64 */
                pk: string;
            } | {
                draft_id: string;
                /** @constant */
                kind: "category";
            };
            base_dropped?: {
                template: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "parameter_template";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "parameter_template";
                };
                category_mapping: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category_parameter";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category_parameter";
                };
                value: string;
            }[];
        } | {
            /** @constant */
            op: "set_name";
            value: string;
            base?: string;
        } | {
            /** @constant */
            op: "set_tags";
            tags: string[];
            base?: string[];
        } | {
            /** @constant */
            op: "set_description";
            value: string | null;
            base?: string | null;
        } | {
            /** @constant */
            op: "set_parameter";
            template: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "parameter_template";
                /** Format: int64 */
                pk: string;
            } | {
                draft_id: string;
                /** @constant */
                kind: "parameter_template";
            };
            category_mapping: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "category_parameter";
                /** Format: int64 */
                pk: string;
            } | {
                draft_id: string;
                /** @constant */
                kind: "category_parameter";
            };
            value: string;
            base?: null | {
                template: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "parameter_template";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "parameter_template";
                };
                category_mapping: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category_parameter";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category_parameter";
                };
                value: string;
            };
        } | {
            /** @constant */
            op: "remove_parameter";
            base?: {
                template: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "parameter_template";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "parameter_template";
                };
                category_mapping: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category_parameter";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "category_parameter";
                };
                value: string;
            };
        } | {
            /** @constant */
            op: "set_mpn";
            company: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "company";
                /** Format: int64 */
                pk: string;
            } | {
                draft_id: string;
                /** @constant */
                kind: "manufacturer";
            };
            mpn: string;
            base?: null | {
                company: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "company";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "manufacturer";
                };
                mpn: string;
            };
        } | {
            /** @constant */
            op: "set_sku";
            company: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "company";
                /** Format: int64 */
                pk: string;
            } | {
                draft_id: string;
                /** @constant */
                kind: "company";
            };
            sku: string;
            base?: null | {
                company: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "company";
                    /** Format: int64 */
                    pk: string;
                } | {
                    draft_id: string;
                    /** @constant */
                    kind: "company";
                };
                sku: string;
            };
        };
        RecordChange: {
            /** @constant */
            kind: "record";
            target: components["schemas"]["RecordRef"];
            operation: components["schemas"]["RecordOperation"];
        };
        CatalogueDraftChange: {
            /** @constant */
            kind: "catalogue_draft";
            /** @constant */
            op: "create";
            drafts: components["schemas"]["CatalogueDraft"][];
            then?: components["schemas"]["RecordChange"];
        } | {
            /** @constant */
            kind: "catalogue_draft";
            /** @constant */
            op: "update";
            draft_id: string;
            update: components["schemas"]["CatalogueDraftUpdate"];
        } | {
            /** @constant */
            kind: "catalogue_draft";
            /** @constant */
            op: "retire";
            draft_id: string;
            /** Format: int64 */
            base: string;
        };
        RecordType: "category" | "company" | "part" | "manufacturer_part" | "supplier_part" | "parameter_template" | "parameter" | "location" | "stock_item" | "tag";
        RecordState: "new" | "exists" | "update" | "choose" | "unsupported";
        RecordOrigin: {
            /** @constant */
            kind: "operator";
        } | {
            /** @constant */
            kind: "step";
            step: components["schemas"]["ProcessingStageV2"];
            proposal_id: string;
            /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
            confidence?: "high" | "medium" | "low";
            /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
            source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
            sources?: components["schemas"]["RecordSources"];
            stated_reason?: string;
            alternatives?: {
                value: string;
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence?: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
            }[];
            chosen_because?: string;
            used?: "accepted" | "provisional";
            reasons?: ("unsearched" | "shared_draft" | "edit_refuses" | "low" | "medium" | "conflict" | "no_sources")[];
            waits_on?: "mpn" | "manufacturer";
            /** @constant */
            blocks?: true;
        } | {
            /** @constant */
            kind: "estimate";
            /** @constant */
            step: "examine";
            proposal_id?: string;
            /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
            confidence?: "high" | "medium" | "low";
            /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
            source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
            sources?: components["schemas"]["RecordSources"];
            stated_reason?: string;
            used?: "accepted" | "provisional";
            reasons?: ("unsearched" | "shared_draft" | "edit_refuses" | "low" | "medium" | "conflict" | "no_sources")[];
            waits_on?: "mpn" | "manufacturer";
            /** @constant */
            blocks?: true;
        } | {
            /** @constant */
            kind: "undetermined";
            /** @constant */
            step: "examine";
            proposal_id: string;
            why: string;
        };
        RecordField: {
            name: string;
            value: string | null;
            origin: components["schemas"]["RecordOrigin"];
        };
        RecordConfirmChange: components["schemas"]["RecordChange"] | {
            /** @constant */
            kind: "part";
            id: string;
            choice: {
                /** @constant */
                mode: "create";
                spec: components["schemas"]["CapturePartSpec"];
            };
        } | {
            /** @constant */
            kind: "start_part";
            label: string;
            spec: components["schemas"]["CapturePartSpec"];
            lot_ids: string[];
        } | {
            /** @constant */
            kind: "lot";
            id: string;
            label: string;
        } | {
            /** @constant */
            kind: "lot";
            id: string;
            quantity: {
                /** @constant */
                mode: "set";
                value: string;
            };
        } | {
            /** @constant */
            kind: "lot";
            id: string;
            quantity?: {
                /** @constant */
                mode: "set";
                value: string;
            };
            stock: components["schemas"]["CaptureLotStockEdit"];
        };
        RecordProposedValue: {
            field: "name" | "description" | "category" | "mpn" | "parameter" | "label" | "quantity" | "batch" | "stock_tags" | "packaging" | "condition" | "stock_notes" | "approximate" | "tag";
            /** Format: int64 */
            template_pk?: string;
            label: string;
            value: string;
            original?: string;
            step: "examine" | "research" | "context";
            steps?: ("examine" | "research" | "context")[];
            /** @constant */
            via?: "match";
            proposal_id?: string;
            /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
            confidence?: "high" | "medium" | "low";
            /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
            source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
            sources?: components["schemas"]["RecordSources"];
            stated_reason?: string;
            manufacturer?: {
                value: string;
                step: "examine" | "research" | "context";
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence?: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                sources?: components["schemas"]["RecordSources"];
                stated_reason?: string;
                used?: "provisional" | "held" | "shown";
                reasons?: ("unsearched" | "shared_draft" | "edit_refuses" | "low" | "medium" | "conflict" | "no_sources")[];
                waits_on?: "mpn" | "manufacturer";
                /** @constant */
                blocks?: true;
            };
            state: "proposed" | "suggestion";
            confirm: components["schemas"]["RecordConfirmChange"] | null;
            blocked?: string;
            tag_check?: "checked" | "name_exists" | "unchecked";
            /** @constant */
            identity_correction?: true;
            used?: "provisional" | "held" | "shown";
            reasons?: ("unsearched" | "shared_draft" | "edit_refuses" | "low" | "medium" | "conflict" | "no_sources")[];
            waits_on?: "mpn" | "manufacturer";
            /** @constant */
            blocks?: true;
        };
        RecordSources: {
            count: number;
            kinds: {
                kind: "photo" | "document" | "observation" | "note" | "answer" | "web_page";
                count: number;
            }[];
            entries: ({
                /** @constant */
                kind: "observation";
                evidence_observation_id: string;
                /** Format: int64 */
                revision: string;
            } | {
                kind: "photo" | "document";
                evidence_id: string;
                version_id: string;
            } | {
                /** @constant */
                kind: "note";
                note_id: string;
            } | {
                /** @constant */
                kind: "answer";
                inbox_item_id: string;
            } | {
                /** @constant */
                kind: "web_page";
                url: string;
                title?: string;
            })[];
            conflict: boolean;
            conflicting: number;
            others: {
                value: string;
                from: {
                    step: components["schemas"]["ProcessingStageV2"];
                    proposal_id: string;
                    alternative: boolean;
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence?: "high" | "medium" | "low";
                    sources: ({
                        /** @constant */
                        kind: "observation";
                        evidence_observation_id: string;
                        /** Format: int64 */
                        revision: string;
                    } | {
                        kind: "photo" | "document";
                        evidence_id: string;
                        version_id: string;
                    } | {
                        /** @constant */
                        kind: "note";
                        note_id: string;
                    } | {
                        /** @constant */
                        kind: "answer";
                        inbox_item_id: string;
                    } | {
                        /** @constant */
                        kind: "web_page";
                        url: string;
                        title?: string;
                    })[];
                }[];
            }[];
        };
        RecordDraftOffer: {
            field: "category" | "parameter" | "manufacturer";
            name: string;
            reason: string | null;
            value?: string;
            template?: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "parameter_template";
                /** Format: int64 */
                pk: string;
            };
            number?: string;
            category_check?: "checked" | "name_exists" | "unchecked";
        };
        RecordKeptOutput: {
            proposal_id: string;
            step: components["schemas"]["ProcessingStage"];
            lot_id: string;
            job_id: string;
            kept_from: string;
            /** Format: int64 */
            kept_under?: string;
            patched_fields?: string[];
        };
        BatchRecord: {
            key: string;
            type: components["schemas"]["RecordType"];
            label: string;
            state: components["schemas"]["RecordState"];
            target: components["schemas"]["RecordRef"] | null;
            fields: components["schemas"]["RecordField"][];
            part_ids: string[];
            lot_ids: string[];
            decision: null | {
                code: "part_choice_required" | "location_required" | "location_conflict" | "location_draft_parent_invalid" | "quantity_required" | "location_groups_unavailable" | "company_proposed_new" | "field_unanswered" | "value_unconfirmed";
                detail: string;
            };
            proposed?: {
                role: "manufacturer" | "supplier";
                name: string;
                reason: string | null;
                number: string | null;
                likely: {
                    reference: {
                        observation_id: string;
                        target_context_id: string;
                        /** @constant */
                        model: "company";
                        /** Format: int64 */
                        pk: string;
                    };
                    label: string;
                    why: string;
                } | null;
                /** @constant */
                can_create?: true;
            };
            unsupported?: {
                field: string;
                value: string;
                why: string;
                reason: string | null;
                nearest?: string;
                category_check?: "checked" | "name_exists" | "unchecked";
            }[];
            draft_offers?: components["schemas"]["RecordDraftOffer"][];
            catalogue_draft?: {
                draft_id: string;
                kind: "category" | "parameter_template" | "category_parameter" | "manufacturer";
            };
            supplier_draft?: {
                draft_id: string;
            };
            /** @constant */
            catalogue_unapplied?: true;
            mapped?: components["schemas"]["RecordMapped"];
            made_by?: {
                /** Format: int64 */
                round_number: string;
                run_id: string | null;
                outcome: "made" | "gone" | "kept" | "unknown";
                /** Format: int64 */
                pk?: string;
                /** @constant */
                changed_since?: true;
                made_as?: string;
            };
            asked?: {
                field: "mpn" | "manufacturer" | "quantity" | "packaging" | "date_code" | "condition";
                line: "question" | "holds_stages" | "holds_approval";
            }[];
            identity?: {
                mpn?: {
                    value: string;
                    step: "examine" | "research";
                    proposal_id: string;
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence?: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    sources?: components["schemas"]["RecordSources"];
                    stated_reason?: string;
                    used: "accepted" | "provisional" | "held" | "shown";
                    reasons?: ("unsearched" | "shared_draft" | "edit_refuses" | "low" | "medium" | "conflict" | "no_sources")[];
                    waits_on?: "mpn" | "manufacturer";
                    /** @constant */
                    blocks?: true;
                };
                manufacturer?: {
                    value: string;
                    step: "examine" | "research";
                    proposal_id: string;
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence?: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    sources?: components["schemas"]["RecordSources"];
                    stated_reason?: string;
                    used: "accepted" | "provisional" | "held" | "shown";
                    reasons?: ("unsearched" | "shared_draft" | "edit_refuses" | "low" | "medium" | "conflict" | "no_sources")[];
                    waits_on?: "mpn" | "manufacturer";
                    /** @constant */
                    blocks?: true;
                };
            };
            proposed_values?: components["schemas"]["RecordProposedValue"][];
            kept_outputs?: components["schemas"]["RecordKeptOutput"][];
            confirm_all?: components["schemas"]["RecordConfirmChange"];
            /** @constant */
            stock_details_unapplied?: true;
            match_target?: {
                decision: "add_stock" | "fill_gaps";
                /** Format: int64 */
                part_pk: string;
                name: string;
                lot_ids: string[];
            };
            fills?: {
                kind: "part_image" | "datasheet" | "parameter";
                label: string;
                state: "ready" | "confirmed_unavailable" | "needs_confirmation" | "needs_file" | "needs_recheck";
                detail: string;
                lot_id?: string;
                /** Format: int64 */
                part_pk?: string;
                /** Format: int64 */
                template_pk?: string;
                proposed?: {
                    value: string;
                    proposal_id: string;
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence?: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    sources?: components["schemas"]["RecordSources"];
                    stated_reason?: string;
                };
                confirmed?: {
                    value: string;
                    source: {
                        /** @constant */
                        kind: "proposal";
                        proposal_id: string;
                    } | {
                        /** @constant */
                        kind: "operator";
                    };
                };
                last_planned?: {
                    /** Format: int64 */
                    round_number: string;
                    run_id: string | null;
                    outcome: "made" | "gone" | "kept" | "unknown" | "waiting" | "not_made";
                    /** @constant */
                    rejected?: true;
                    refused_fields?: string[];
                    conflict?: components["schemas"]["SupportedEffectConflict"];
                    /** @constant */
                    target_deleted?: true;
                    ruled_out_by?: {
                        kind: components["schemas"]["SupportedEffectKind"];
                        /** @constant */
                        rejected?: true;
                        refused_fields?: string[];
                        conflict?: components["schemas"]["SupportedEffectConflict"];
                        /** @constant */
                        target_deleted?: true;
                    };
                    /** Format: int64 */
                    key_owner?: string;
                    existing_record?: {
                        /** Format: int64 */
                        pk: string;
                        value: string | null;
                    };
                    planned?: string;
                    /** @constant */
                    confirmed_since?: true;
                };
                claimed_by?: {
                    /** Format: int64 */
                    round_number: string;
                    run_id: string | null;
                    outcome: "made" | "gone" | "kept" | "unknown" | "waiting" | "not_made";
                    /** @constant */
                    rejected?: true;
                    refused_fields?: string[];
                    conflict?: components["schemas"]["SupportedEffectConflict"];
                    /** @constant */
                    target_deleted?: true;
                    ruled_out_by?: {
                        kind: components["schemas"]["SupportedEffectKind"];
                        /** @constant */
                        rejected?: true;
                        refused_fields?: string[];
                        conflict?: components["schemas"]["SupportedEffectConflict"];
                        /** @constant */
                        target_deleted?: true;
                    };
                    /** Format: int64 */
                    key_owner?: string;
                    existing_record?: {
                        /** Format: int64 */
                        pk: string;
                        value: string | null;
                    };
                    live: boolean;
                    /** Format: int64 */
                    stock_item?: string;
                };
            }[];
            part_changes?: {
                kind: "parameter" | "manufacturer_part" | "supplier_part";
                label: string;
                state: "ready" | "confirmed_unavailable" | "needs_confirmation";
                detail: string;
                lot_id: string;
                /** Format: int64 */
                part_pk: string;
                /** Format: int64 */
                template_pk?: string;
                proposed?: {
                    value: string;
                    proposal_id: string;
                    company?: string;
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence?: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    sources?: components["schemas"]["RecordSources"];
                    stated_reason?: string;
                };
                confirmed?: {
                    value: string;
                    source: {
                        /** @constant */
                        kind: "proposal";
                        proposal_id: string;
                    } | {
                        /** @constant */
                        kind: "operator";
                    };
                    expected: {
                        /** Format: int64 */
                        row_pk: string;
                        data: string;
                    };
                };
                chosen?: {
                    company: {
                        observation_id: string;
                        target_context_id: string;
                        /** @constant */
                        model: "company";
                        /** Format: int64 */
                        pk: string;
                    } | {
                        draft_id: string;
                        /** @constant */
                        kind: "manufacturer";
                    } | {
                        draft_id: string;
                        /** @constant */
                        kind: "company";
                    };
                    number: string;
                };
                last_planned?: {
                    /** Format: int64 */
                    round_number: string;
                    run_id: string | null;
                    outcome: "made" | "gone" | "kept" | "unknown" | "waiting" | "not_made";
                    /** @constant */
                    rejected?: true;
                    refused_fields?: string[];
                    conflict?: components["schemas"]["SupportedEffectConflict"];
                    /** @constant */
                    target_deleted?: true;
                    ruled_out_by?: {
                        kind: components["schemas"]["SupportedEffectKind"];
                        /** @constant */
                        rejected?: true;
                        refused_fields?: string[];
                        conflict?: components["schemas"]["SupportedEffectConflict"];
                        /** @constant */
                        target_deleted?: true;
                    };
                    /** Format: int64 */
                    key_owner?: string;
                    existing_record?: {
                        /** Format: int64 */
                        pk: string;
                        value: string | null;
                    };
                    planned?: string;
                    /** @constant */
                    confirmed_since?: true;
                };
                claimed_by?: {
                    /** Format: int64 */
                    round_number: string;
                    run_id: string | null;
                    outcome: "made" | "gone" | "kept" | "unknown" | "waiting" | "not_made";
                    /** @constant */
                    rejected?: true;
                    refused_fields?: string[];
                    conflict?: components["schemas"]["SupportedEffectConflict"];
                    /** @constant */
                    target_deleted?: true;
                    ruled_out_by?: {
                        kind: components["schemas"]["SupportedEffectKind"];
                        /** @constant */
                        rejected?: true;
                        refused_fields?: string[];
                        conflict?: components["schemas"]["SupportedEffectConflict"];
                        /** @constant */
                        target_deleted?: true;
                    };
                    /** Format: int64 */
                    key_owner?: string;
                    existing_record?: {
                        /** Format: int64 */
                        pk: string;
                        value: string | null;
                    };
                    live: boolean;
                    /** Format: int64 */
                    stock_item?: string;
                };
            }[];
            /** @constant */
            part_changes_unapplied?: true;
            datasheet_fetch?: {
                lot_id: string;
                url: string;
                copy?: {
                    evidence_id: string;
                    state: "preparing" | "usable" | "unusable";
                    /** @constant */
                    too_large?: true;
                };
            };
            location_proposal?: {
                /** Format: int64 */
                pk: string;
                target_context_id: string;
                reasons: {
                    lot_id: string;
                    reason: string;
                    /** Format: int64 */
                    part_pk: string;
                }[];
                observation_id: string | null;
            };
            reuse?: {
                reference: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "part";
                    /** Format: int64 */
                    pk: string;
                };
                label: string;
                reason: string;
            };
            category_reason?: {
                reason: string | null;
                alternative: {
                    name: string;
                    reason: string | null;
                } | null;
            };
            required_missing?: {
                /** Format: int64 */
                template_pk: string;
                name: string;
                reason: string | null;
            }[];
        };
        BatchRecords: {
            batch_id: string;
            /** Format: int64 */
            revision: string;
            counts: {
                type: components["schemas"]["RecordType"];
                new: number;
                existing: number;
                decide: number;
            }[];
            records: components["schemas"]["BatchRecord"][];
        };
        RecordMapped: {
            model: "part" | "company" | "category" | "parameter_template" | "location";
            /** Format: int64 */
            pk: string;
        };
        RecordExistingLookupRequest: {
            /** Format: int64 */
            revision: string;
            keys: string[];
        };
        RecordExistingValues: {
            target_context_id: string;
            records: ({
                key: string;
                /** @constant */
                status: "found";
                fields: {
                    name: string;
                    value: string | null;
                }[];
            } | {
                key: string;
                status: "not_found" | "unavailable";
            })[];
            truncated: boolean;
        };
        ExistingPartHoldings: {
            target_context_id: string;
            /** Format: int64 */
            part_pk: string;
            status: "found" | "not_found" | "unavailable";
            locked: boolean;
            purchaseable: boolean | null;
            parameters: {
                rows: {
                    /** Format: int64 */
                    row_pk: string;
                    /** Format: int64 */
                    template_pk: string;
                    name: string | null;
                    data: string;
                }[];
                complete: boolean;
            } | null;
            manufacturer_parts: {
                rows: {
                    /** Format: int64 */
                    row_pk: string;
                    /** Format: int64 */
                    company_pk: string;
                    company: string;
                    number: string | null;
                }[];
                complete: boolean;
            } | null;
            supplier_parts: {
                rows: {
                    /** Format: int64 */
                    row_pk: string;
                    /** Format: int64 */
                    company_pk: string;
                    company: string;
                    number: string | null;
                }[];
                complete: boolean;
            } | null;
        };
        BoughtAs: {
            /** Format: int64 */
            pk: string;
        } | {
            number: string;
        } | {
            /** @constant */
            no_number: true;
        };
        BoughtAsBasis: {
            part: {
                /** Format: int64 */
                pk: string;
            } | {
                part_subject_id: string;
            };
            supplier: {
                /** Format: int64 */
                pk: string;
            } | {
                draft_id: string;
            };
            numbers: string[];
        };
        LotBoughtAs: {
            /** @constant */
            state: "not_ordered";
        } | {
            /** @constant */
            state: "unavailable";
        } | {
            /** @constant */
            state: "read";
            supplier_name: string;
            basis: components["schemas"]["BoughtAsBasis"];
            options: {
                choice: components["schemas"]["BoughtAs"];
                number: string;
                pack_size: string;
                placeholder: boolean;
                from_other_lot: boolean;
            }[];
            outcome: "found" | "unclear" | "missing" | "none" | "gone" | "not_purchaseable";
            found: components["schemas"]["BoughtAs"] | null;
            chosen: components["schemas"]["BoughtAs"] | null;
        };
        CatalogueModel: "location" | "supplier" | "category" | "manufacturer" | "parameter_template" | "part";
        CatalogueQuery: {
            q: string;
        };
        CatalogueLocation: {
            /** @constant */
            kind: "location";
            /** Format: int64 */
            pk: string;
            name: string;
            description: string;
            path: string;
            parent_pk: string | null;
            structural: boolean;
        };
        CatalogueSupplier: {
            /** @constant */
            kind: "supplier";
            /** Format: int64 */
            pk: string;
            name: string;
            description: string;
            manufacturer: boolean;
        };
        CatalogueCategory: {
            /** @constant */
            kind: "category";
            /** Format: int64 */
            pk: string;
            name: string;
            description: string;
            path: string;
            parent_pk: string | null;
            structural: boolean;
        };
        CatalogueManufacturer: {
            /** @constant */
            kind: "manufacturer";
            /** Format: int64 */
            pk: string;
            name: string;
            description: string;
            supplier: boolean;
        };
        CatalogueParameterTemplate: {
            /** @constant */
            kind: "parameter_template";
            /** Format: int64 */
            pk: string;
            name: string;
            description: string;
            units: string;
        };
        CataloguePart: {
            /** @constant */
            kind: "part";
            /** Format: int64 */
            pk: string;
            name: string;
            description: string;
            ipn: string;
            active: boolean;
            virtual: boolean;
        };
        CatalogueRecord: components["schemas"]["CatalogueLocation"] | components["schemas"]["CatalogueSupplier"] | components["schemas"]["CatalogueCategory"] | components["schemas"]["CatalogueManufacturer"] | components["schemas"]["CatalogueParameterTemplate"] | components["schemas"]["CataloguePart"];
        CatalogueCoverage: {
            loaded: number;
            total: number;
            truncated: boolean;
        };
        CatalogueSearch: {
            model: components["schemas"]["CatalogueModel"];
            target_context_id: string;
            query: string;
            results: components["schemas"]["CatalogueRecord"][];
            coverage: components["schemas"]["CatalogueCoverage"];
            exact_id: {
                /** @constant */
                status: "not_requested";
            } | {
                /** @constant */
                status: "not_found";
            } | {
                /** @constant */
                status: "found";
                record: components["schemas"]["CatalogueRecord"];
            };
        };
        CatalogueCandidates: {
            model: components["schemas"]["CatalogueModel"];
            target_context_id: string;
            candidates: components["schemas"]["CatalogueRecord"][];
            coverage: components["schemas"]["CatalogueCoverage"];
        };
        CategoryMappings: {
            target_context_id: string;
            /** Format: int64 */
            category_pk: string;
            mappings: {
                /** Format: int64 */
                pk: string;
                /** Format: int64 */
                template_pk: string;
            }[];
        };
        ConnectionStatus: {
            actor_id: string;
            target_id: string;
            target_context_id: string;
            target: {
                state: "unconfigured" | "unknown" | "reachable" | "unavailable";
                freshness: "unobserved" | "fresh" | "stale";
                observed_at: string | null;
                root_responded?: boolean;
                failure_code: ("invalid_configuration" | "timeout" | "http_error" | "redirect_refused" | "unexpected_response" | "unavailable" | "unauthorized") | null;
                navigation_url: string | null;
                label: string | null;
                version?: string | null;
                kind: "owned_test" | "configured";
                writes?: "owned_test" | "local_inventree" | "designated_server" | "none";
                stock_details?: boolean;
                purchase_orders?: boolean;
                write_label?: string | null;
                writer_username?: string | null;
                credential_source?: "environment" | "saved";
                credential_saved_at?: string | null;
            };
        };
        HeaderWorkQuery: {
            batch_id?: string;
        };
        HeaderWork: {
            actor_id: string;
            target_id: string;
            target_context_id: string;
            observed_at: string;
            work: ({
                /** @constant */
                kind: "processing";
                id: string;
                batch_id: string;
                attempt_id: string;
                stage: components["schemas"]["ProcessingStageV2"];
                state: components["schemas"]["ProcessingState"];
                input_current: boolean | null;
                blocked_code: components["schemas"]["ProcessingBlocker"] | null;
                /** @constant */
                parked?: true;
                /** @constant */
                resume_unavailable?: true;
                steps: {
                    stage: components["schemas"]["ProcessingStageV2"];
                    state: components["schemas"]["ProcessingState"];
                }[];
                steps_complete: boolean;
            } | {
                /** @constant */
                kind: "import";
                id: string;
                batch_id: string;
                /** @constant */
                stage: "inventory";
                state: "queued" | "running" | "stopping" | "settled_complete" | "settled_incomplete" | "recovery_required";
                round_need?: "queue" | "recover" | "check" | "not_made";
                steps: {
                    name: "approval" | "dispatch" | "inventory";
                    state: "confirmed" | "not_requested" | "queued" | "running" | "finished" | "interrupted" | "none" | "unknown" | "mixed";
                }[];
                steps_complete: boolean;
            })[];
            active_sessions: {
                attempt_id: string;
                batch_id: string;
                job_id: string;
                stage: components["schemas"]["ProcessingStageV2"];
                state: components["schemas"]["ProcessingState"];
                selection: components["schemas"]["AgentSelection"] | null;
                actual_model: string | null;
                progress: "queued" | "starting" | "responding" | "settled";
                occupies_lane: boolean;
                session_state: components["schemas"]["SessionState"] | null;
                latest_status: components["schemas"]["SessionLatestStatus"] | null;
                current: boolean;
            }[];
            batch_steps: {
                batch_id: string;
                paused: boolean;
                /** @constant */
                batch_archived?: true;
                lots: number;
                steps: {
                    examine: {
                        jobs: number;
                        ready: number;
                        running: number;
                        waiting: number;
                        queued: number;
                        questions: number;
                        failed: number;
                        ready_lots: number;
                    };
                    research: {
                        jobs: number;
                        ready: number;
                        running: number;
                        waiting: number;
                        queued: number;
                        questions: number;
                        failed: number;
                        ready_lots: number;
                    };
                    images: {
                        jobs: number;
                        ready: number;
                        running: number;
                        waiting: number;
                        queued: number;
                        questions: number;
                        failed: number;
                        ready_lots: number;
                    };
                };
                match_work: components["schemas"]["MatchWork"];
            }[];
            paused_batches: {
                batch_id: string;
                title: string;
            }[];
            paused_truncated: boolean;
            /** @constant */
            waiting_truncated?: true;
            work_truncated: boolean;
            sessions_truncated: boolean;
        };
        InventoryCredentialReplace: {
            token: string;
        };
        InventoryCredential: {
            credential_source: "environment" | "saved";
            credential_saved_at: string | null;
        };
        AttentionItem: {
            key: string;
            group: "question" | "problem" | "failed_job" | "changed_lot" | "decision" | "result";
            tab: "processing" | "review" | "changes";
            title: string;
            detail: string | null;
            question?: {
                steps: {
                    kind: "choice" | "number" | "text";
                    options?: number;
                    assumption: string;
                }[];
            };
            route: string;
        };
        BatchAttention: {
            batch_id: string;
            /** Format: int64 */
            revision: string;
            processing: {
                questions: number;
                failed: number;
                running: number;
                lots: number;
                paused: boolean;
                /** @constant */
                batch_archived?: true;
                match?: {
                    questions: number;
                    searching: number;
                };
                match_work?: components["schemas"]["MatchWork"];
                steps: {
                    examine: {
                        questions: number;
                        failed: number;
                        jobs: number;
                        ready: number;
                        running: number;
                        waiting: number;
                        queued: number;
                        ready_lots: number;
                    };
                    research: {
                        questions: number;
                        failed: number;
                        jobs: number;
                        ready: number;
                        running: number;
                        waiting: number;
                        queued: number;
                        ready_lots: number;
                    };
                    images: {
                        questions: number;
                        failed: number;
                        jobs: number;
                        ready: number;
                        running: number;
                        waiting: number;
                        queued: number;
                        ready_lots: number;
                    };
                };
            };
            review: {
                to_check: number;
                changed_after_review: number;
                needs_answer: number;
                to_decide: number;
                records: number;
            };
            changes: {
                ready: number;
                failed: number;
                uncertain: number;
                to_queue: number;
                runs: number;
            };
            items: components["schemas"]["AttentionItem"][];
            items_truncated: boolean;
        };
        InventoryModel: "part" | "location" | "category" | "parameter_template" | "category_parameter" | "company";
        InventoryPartSpec: {
            name: string;
            description?: string;
            category: {
                observation_id: string;
                target_context_id: string;
                /** @constant */
                model: "category";
                /** Format: int64 */
                pk: string;
            };
            parameters: {
                template: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "parameter_template";
                    /** Format: int64 */
                    pk: string;
                };
                category_mapping: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category_parameter";
                    /** Format: int64 */
                    pk: string;
                };
                value: string;
            }[];
            manufacturer: null | {
                company: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "company";
                    /** Format: int64 */
                    pk: string;
                };
                mpn: string;
            };
            supplier: null | {
                company: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "company";
                    /** Format: int64 */
                    pk: string;
                };
                sku: string;
            };
            tags: string[];
        };
        InventoryMapping: {
            /** @constant */
            kind: "category";
        } | {
            /** @constant */
            kind: "parameter_template";
            model_type: "part.part" | null;
            enabled: boolean;
        } | {
            /** @constant */
            kind: "category_parameter";
            /** Format: int64 */
            category_id: string;
            /** Format: int64 */
            template_id: string;
        } | {
            /** @constant */
            kind: "company";
            manufacturer: boolean;
            supplier: boolean;
        };
        SupportedEffectKind: "create_stock" | "create_part" | "parameter" | "manufacturer" | "supplier" | "part_attachment" | "create_location" | "create_company" | "create_category" | "create_template" | "create_category_link" | "create_manufacturer" | "part_image" | "datasheet_fill" | "parameter_fill" | "parameter_change" | "add_manufacturer_part" | "add_supplier_part" | "manufacturer_datasheet" | "create_order" | "order_note" | "create_order_line" | "issue_order" | "complete_order" | "link_stock_barcode" | "stock_tags" | "stock_note" | "stock_attachment";
        SupportedEffectConflict: "image_present" | "datasheet_present" | "parameter_present" | "parameter_filled" | "parameter_missing" | "attribution_key_taken" | "attribution_conflict" | "attribution_key_unlinked" | "link_not_attributed" | "attachment_parent_missing" | "link_item_missing" | "part_missing" | "own_record_missing" | "tags_conflict" | "existing_value_changed" | "part_locked" | "parameter_value_refused" | "manufacturer_part_present" | "supplier_part_present" | "company_role_missing" | "part_not_purchaseable" | "create_not_made" | "record_kept_as_found" | "earlier_stock_found" | "order_not_unique" | "order_differs" | "order_status_changed" | "order_line_differs" | "order_line_received" | "order_settings_changed" | "order_left_as_is" | "part_virtual";
        SupportedEffectPreview: {
            operation_key: string;
            part_subject_id: string;
            kind: components["schemas"]["SupportedEffectKind"];
            label: string;
            dependencies: string[];
            inputs: {
                [key: string]: string;
            };
            choices?: string[];
        };
        PartOutput: {
            label: string;
            operation_key: string;
            part_subject_id: string;
            spec_sha256: string;
            certainty: "none" | "unknown" | "confirmed";
            remote_pks: string[];
            usable: boolean;
            /** @constant */
            deleted?: true;
            verification: null | "matches" | "missing_or_changed" | "unavailable";
        };
        MatchingStock: {
            /** Format: int64 */
            pk: string;
            quantity: string;
            location_pk: null | string;
            batch: string;
            inventree_created: string;
        };
        EffectRecordCheck: {
            /** Format: int64 */
            remote_pk: string;
            found: "differs" | "elsewhere" | "older" | "missing" | "unreadable";
            fields: string[];
            keepable: boolean;
        };
        EffectAnswers: {
            lost: null | {
                not_made_from: string;
                not_made_ready: boolean;
                matching_stock: components["schemas"]["MatchingStock"][];
                stock_unread: boolean;
            };
            check: null | components["schemas"]["EffectRecordCheck"];
        };
        HandAnswer: "done" | "nothing_to_do";
        HandRecord: {
            answer: components["schemas"]["HandAnswer"];
            answered_at: string;
        };
        StepRecord: {
            model: "part" | "stockitem" | "manufacturerpart" | "purchaseorder";
            /** Format: int64 */
            pk: string;
            /** @constant */
            deleted?: true;
        };
        SupportedEffectResult: {
            operation_key: string;
            part_subject_id: string;
            kind: components["schemas"]["SupportedEffectKind"];
            label: string;
            dependencies: string[];
            inputs: {
                [key: string]: string;
            };
            choices?: string[];
            certainty: "none" | "unknown" | "confirmed";
            remote_pks: string[];
            verification: null | "matches" | "missing_or_changed" | "unavailable";
            recovery_action: null | "resume_effect" | "verify_effect" | "resend_link" | "settle_without_link" | "resend_tags" | "resend_receive" | "settle_not_received" | "resend_order_action" | "leave_order_as_is";
            /** @constant */
            rejected?: true;
            refused_fields?: string[];
            conflict?: components["schemas"]["SupportedEffectConflict"];
            effect_answered_at?: string;
            effect_answers?: components["schemas"]["EffectAnswers"];
            /** Format: int64 */
            key_owner?: string;
            existing_record?: {
                /** Format: int64 */
                pk: string;
                value: string | null;
            };
            /** @constant */
            attribution_unreadable?: true;
            /** @constant */
            target_deleted?: true;
            deleted_need?: string;
            not_sent_because?: "not_made" | "kept_as_found";
            /** @constant */
            parent_deleted?: true;
            /** Format: int64 */
            moved_to_part?: string;
            /** Format: int64 */
            stock_item?: string;
            /** @constant */
            may_prepare_again?: true;
            /** @constant */
            needs_nobody?: true;
            wanted_by?: string[];
            goes_on?: components["schemas"]["StepRecord"];
            hand_answers?: components["schemas"]["HandAnswer"][];
            hand_record?: components["schemas"]["HandRecord"];
            prepared_again?: {
                /** Format: int64 */
                round_number: string;
                run_id: string | null;
            };
        };
        ManualScope: {
            /** Format: int64 */
            expected_batch_revision: string;
            selected_lot_ids: string[];
        };
        ManualPrepareScope: {
            /** Format: int64 */
            expected_batch_revision: string;
            selected_lot_ids: string[];
            finishes_order?: boolean;
            attaches_archive?: boolean;
        };
        ManualIssue: {
            code: string;
            message: string;
            lot_id: string | null;
            run_id: string | null;
            catalogue?: {
                draft_id: string;
                kind: "category" | "parameter_template" | "category_parameter" | "manufacturer";
                existing: null | {
                    /** Format: int64 */
                    pk: string;
                    label: string;
                };
            };
            existing_order?: {
                /** Format: int64 */
                pk: string;
                label: string;
            };
        };
        ManualEffect: {
            lot_id: string;
            lot_label: string;
            part_label: string;
            quantity: string;
            location_id: string | null;
            location_label: string;
            location_operation_key?: string;
            contribution_key: string;
            barcode: string;
            stock_details?: components["schemas"]["ManualStockDetails"];
            /** Format: int64 */
            part_id: string;
        } | {
            lot_id: string;
            lot_label: string;
            part_label: string;
            quantity: string;
            location_id: string | null;
            location_label: string;
            location_operation_key?: string;
            contribution_key: string;
            barcode: string;
            stock_details?: components["schemas"]["ManualStockDetails"];
            part_id: null;
            part_operation_key: string;
        };
        ManualStockDetails: {
            batch?: string;
            packaging?: string;
            condition?: "ok" | "unopened" | "attention" | "damaged" | "quarantined";
            notes?: string;
            price?: {
                amount: string;
                currency: string;
            };
            tags?: string[];
            not_set?: ("batch" | "tags" | "packaging" | "condition" | "notes" | "price" | "approximate")[];
        };
        ManualEvidenceArchive: {
            chosen: boolean;
            held_already: boolean;
            byte_size: string;
            file_count: string;
            left_out: {
                name: string;
                byte_size: string;
            }[];
        };
        ManualPreview: {
            id: string;
            batch_id: string;
            selected_lot_ids: string[];
            remaining_lot_ids: string[];
            plan_sha256: string;
            review_fingerprint: string;
            /** Format: int64 */
            target_revision: string;
            capability: "owned-fake-effects/5" | "inventree-effects/2";
            attachments?: components["schemas"]["ManualAttachment"][];
            part_attachments?: components["schemas"]["ManualPartAttachment"][];
            evidence?: components["schemas"]["ManualMediaEvidence"][];
            media_inputs_sha256?: string;
            supported_effects?: components["schemas"]["SupportedEffectPreview"][];
            catalogue_notes?: {
                operation_key: string;
                existing: {
                    /** Format: int64 */
                    pk: string;
                    label: string;
                };
            }[];
            record_file_counts?: {
                model: "part" | "manufacturerpart" | "supplierpart" | "stockitem" | "company" | "purchaseorder";
                count: string;
            }[];
            order_plan?: components["schemas"]["ManualOrderPlan"];
            evidence_archive?: components["schemas"]["ManualEvidenceArchive"];
            effects: components["schemas"]["ManualEffect"][];
        };
        ManualAttachment: {
            version_id: string;
            evidence_id: string;
            blob_sha256: string;
            byte_size: string;
            media_type: "image/jpeg" | "image/png" | "application/pdf";
            kind: "original" | "derived";
            original_version_id: string;
            original_sha256: string;
            recipe_sha256: string | null;
            artifact_key: string;
            lot_id: string;
            lot_label: string;
            evidence_label: string;
            /** @constant */
            destination: "stock_attachment";
        };
        ManualPartAttachment: {
            version_id: string;
            evidence_id: string;
            blob_sha256: string;
            byte_size: string;
            media_type: "image/jpeg" | "image/png" | "application/pdf";
            kind: "original" | "derived";
            original_version_id: string;
            original_sha256: string;
            recipe_sha256: string | null;
            artifact_key: string;
            part_subject_id: string;
            part_label: string;
            /** @constant */
            destination: "part_attachment";
            prior_run_id: string | null;
            prior_remote_pk: string | null;
            /** Format: int64 */
            part_id: string;
        } | {
            version_id: string;
            evidence_id: string;
            blob_sha256: string;
            byte_size: string;
            media_type: "image/jpeg" | "image/png" | "application/pdf";
            kind: "original" | "derived";
            original_version_id: string;
            original_sha256: string;
            recipe_sha256: string | null;
            artifact_key: string;
            part_subject_id: string;
            part_label: string;
            /** @constant */
            destination: "part_attachment";
            prior_run_id: string | null;
            prior_remote_pk: string | null;
            part_id: null;
            part_operation_key: string;
        };
        ManualMediaEvidence: {
            version_id: string;
            evidence_id: string;
            blob_sha256: string;
            byte_size: string;
            media_type: "image/jpeg" | "image/png" | "application/pdf";
            kind: "original" | "derived";
            original_version_id: string;
            original_sha256: string;
            recipe_sha256: string | null;
        };
        ManualPreparationResult: {
            /** @constant */
            status: "prepared";
            preparation: components["schemas"]["ManualPreview"];
        } | {
            /** @constant */
            status: "blocked";
            issues: components["schemas"]["ManualIssue"][];
            issue_groups?: string;
        };
        PreparationIssuePage: {
            /** @constant */
            kind: "groups";
            groups: {
                lot_id: string | null;
                code: string;
                count: number;
                details: string;
            }[];
            next: string | null;
        } | {
            /** @constant */
            kind: "details";
            issues: components["schemas"]["ManualIssue"][];
            next: string | null;
        };
        ManualReviewResult: {
            reviewed_subject_ids: string[];
            cursor: components["schemas"]["LiveCursor"];
        };
        ManualAccepted: {
            run_id: string;
            approval_id: string;
            preparation_id: string;
        };
        ManualRunCommand: components["schemas"]["Cancellation"];
        EffectAnswer: {
            /** @constant */
            kind: "name_record";
            /** Format: int64 */
            remote_pk: string;
        } | {
            /** @constant */
            kind: "settle_not_made";
            not_these: string[];
        } | {
            /** @constant */
            kind: "keep_as_found";
            /** Format: int64 */
            remote_pk: string;
        };
        ManualRecoveryCommand: {
            /** Format: int64 */
            expected_run_revision: string;
            effect_keys: string[];
        } | {
            /** Format: int64 */
            expected_run_revision: string;
            assessment_keys: string[];
        } | {
            /** Format: int64 */
            expected_run_revision: string;
            effect_key: string;
            answer: components["schemas"]["EffectAnswer"];
        };
        HandRecordCommand: {
            /** Format: int64 */
            expected_run_revision: string;
            effect_key: string;
            answer: components["schemas"]["HandAnswer"] | null;
        };
        ManualRun: {
            run_id: string;
            approval_id: string;
            preparation_id: string;
            batch_id: string;
            /** Format: int64 */
            revision: string;
            /** Format: int64 */
            round_number: string;
            approved_at: string;
            capability: "owned-fake-effects/5" | "inventree-effects/2";
            state: "queued" | "running" | "stopping" | "settled_complete" | "settled_incomplete" | "recovery_required";
            effect_certainty: "none" | "confirmed" | "unknown" | "mixed";
            part_attachments?: components["schemas"]["ManualPartAttachment"][];
            part_outputs?: components["schemas"]["PartOutput"][];
            record_files?: {
                state: "waiting" | "queued" | "sending" | "stopping" | "ended";
                ended: ("done" | "failed" | "stopped" | "cancelled" | "not_settled" | "unavailable" | "interrupted") | null;
                waiting_on?: "server_version_unsupported" | "server_version_unreadable" | "writer_identity_changed" | "writer_identity_unreadable";
                total: number;
                attached: number;
                unattached: {
                    model: "part" | "manufacturerpart" | "supplierpart" | "stockitem" | "company" | "purchaseorder";
                    /** Format: int64 */
                    pk: string;
                    reason: "not_sent" | "refused" | "not_allowed" | "not_known" | "changed" | "record_deleted";
                }[];
                round_archive?: {
                    file_count: string;
                    left_out: {
                        name: string;
                        byte_size: string;
                    }[];
                    result: "attached" | "held_already" | "not_sent" | "refused" | "not_allowed" | "not_known" | "changed" | "record_deleted";
                };
                can_attach: boolean;
                can_stop: boolean;
            };
            round_order?: {
                draft_id: string;
                pk: string | null;
                number: string | null;
                made?: "made" | "gone" | "kept" | "unknown" | "waiting" | "not_made";
                last_read: {
                    status: "pending" | "placed" | "on_hold" | "complete" | "cancelled" | "lost" | "returned" | "deleted";
                    read_at: string;
                } | null;
            };
            supported_effects?: components["schemas"]["SupportedEffectResult"][];
            confirmed_stock_ids: string[];
            attributed_stock_ids: string[];
            cancellation_requested: boolean;
            dispatch_state: "not_requested" | "queued" | "running" | "finished" | "interrupted";
            dispatch_waiting?: "server_version_unsupported" | "server_version_unreadable" | "writer_identity_changed" | "writer_identity_unreadable";
            operations: {
                operation_key: string;
                lot_id: string;
                lot_label: string;
                quantity: string;
                certainty: "none" | "confirmed" | "unknown";
                remote_pk: string | null;
                part_label: string;
                location_label: string;
                unplaced?: {
                    location_pk: string | null;
                };
            }[];
            cursor: components["schemas"]["LiveCursor"];
        };
        ManualWorkspace: {
            batch_id: string;
            /** Format: int64 */
            revision: string;
            supported: boolean;
            capability: ("owned-fake-effects/5" | "inventree-effects/2") | null;
            lots: {
                lot_id: string;
                reviewed: boolean;
                issues: components["schemas"]["ManualIssue"][];
            }[];
            runs: components["schemas"]["ManualRun"][];
            preparations: components["schemas"]["ManualPreview"][];
            preparations_truncated: boolean;
            cursor: components["schemas"]["LiveCursor"];
        };
        ManualActivity: {
            runs: {
                batch_id: string;
                run_id: string;
                state: "queued" | "running" | "stopping" | "settled_complete" | "settled_incomplete" | "recovery_required";
            }[];
            truncated: boolean;
        };
        CapturePurchaseOrder: {
            enabled: boolean;
            draft_id: string;
            receiving: "receive" | "link";
            missing_sku: "link" | "ask" | "placeholder";
        };
        ManualOrderPlan: {
            existing: null | {
                /** Format: int64 */
                pk: string;
                label: string;
            };
            supplier_label: string;
            number: null | string;
            purchase_date: null | string;
            description: string;
            currency: null | string;
            note: null | string;
            receiving: "receive" | "link";
            lots: {
                lot_id: string;
                added: "received" | "linked" | "off_order";
                line: null | {
                    state: "new" | "exists";
                    supplier_part: {
                        pk: null | string;
                        number: string;
                        placeholder: boolean;
                    };
                    packs: string;
                    pack_size: string;
                    price: null | {
                        amount: string;
                        currency: string;
                    };
                };
                no_line_because?: "no_supplier_part" | "order_complete";
            }[];
            finishes: {
                offered: boolean;
                chosen: boolean;
                outstanding: string[];
            };
            warnings: {
                code: "order_no_number" | "order_dated_today" | "order_zero_price_dropped" | "order_uses_part_packaging" | "order_other_supplier" | "order_lot_without_line" | "order_closes_early" | "order_already_complete" | "order_line_left_over" | "order_found";
                message: string;
                lot_id: null | string;
            }[];
        };
        PreparationNode: {
            key: string;
            kind: "category" | "parameter_template" | "category_parameter" | "company" | "part" | "manufacturer_part" | "supplier_part" | "parameter" | "location" | "stock_item" | "attachment" | "purchase_order" | "order_line";
            label: string;
            detail: string | null;
            state: "new" | "update" | "exists" | "choose" | "not_ticked";
            parent_key: string | null;
            location_key: string | null;
            lot_id: string | null;
            part_subject_id: string | null;
            stock_details?: components["schemas"]["ManualStockDetails"];
            changes?: {
                field: string;
                before: string | null;
                after: string | null;
            }[];
        };
        PreparationTree: {
            preparation_id: string;
            plan_version: string;
            nodes: components["schemas"]["PreparationNode"][];
            complete: boolean;
        };
        ProcessingStageV2: "examine" | "research" | "images";
        ProcessingCommandV5: {
            /** @constant */
            schema_version: "bench-intake-processing-command/5";
            job_id: string;
            attempt_id: string;
            input_id: string;
            input_sha256: string;
            profile_id: "native-agent/3" | "shared-vm-agent/4" | "synthetic-session/1";
            /** @constant */
            handler_version: "processing/5";
            command_id: string;
        };
        ProcessingField: "markings" | "identity" | "quantity" | "research" | "images";
        ProcessingReliance: {
            fields: components["schemas"]["ProcessingField"][];
            sources: ({
                /** @constant */
                kind: "note";
                note_id: string;
                text_sha256: string;
            } | {
                /** @constant */
                kind: "media_version";
                evidence_id: string;
                version_id: string;
                sha256: string;
            } | {
                /** @constant */
                kind: "evidence_observation";
                evidence_observation_id: string;
                /** Format: int64 */
                revision: string;
            } | {
                /** @constant */
                kind: "observation_set";
                lot_id: string;
                /** Format: int64 */
                version: string;
            } | {
                /** @constant */
                kind: "inbox_item";
                inbox_item_id: string;
            } | {
                /** @constant */
                kind: "proposal";
                proposal_id: string;
            })[];
            values?: {
                lot_id: string;
                field: "quantity" | "packaging" | "date_code" | "condition";
                ref: string;
            }[];
        };
        CatalogueProposal: {
            category: ({
                /** @constant */
                choice: "existing";
                reference: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category";
                    /** Format: int64 */
                    pk: string;
                };
                sources: components["schemas"]["ProcessingSource"][];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                reason?: string;
                alternative?: {
                    name: string;
                    reason?: string;
                };
            } | {
                /** @constant */
                choice: "proposed_new";
                name: string;
                reason: string;
                sources: components["schemas"]["ProcessingSource"][];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
            }) | null;
            parameters: {
                name: string;
                value: string;
                template: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "parameter_template";
                    /** Format: int64 */
                    pk: string;
                } | null;
                category_mapping: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category_parameter";
                    /** Format: int64 */
                    pk: string;
                } | null;
                sources: components["schemas"]["ProcessingSource"][];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                alternatives?: {
                    value: string;
                    sources: components["schemas"]["ProcessingSource"][];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                }[];
                chosen_because?: string;
            }[];
            not_reused?: {
                part: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "part";
                    /** Format: int64 */
                    pk: string;
                };
                label: string;
                reason: string;
            };
            required_missing?: {
                name: string;
                template: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "parameter_template";
                    /** Format: int64 */
                    pk: string;
                };
                category_mapping: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category_parameter";
                    /** Format: int64 */
                    pk: string;
                };
                reason: string;
            }[];
            manufacturer: {
                company: {
                    /** @constant */
                    choice: "existing";
                    reference: {
                        observation_id: string;
                        target_context_id: string;
                        /** @constant */
                        model: "company";
                        /** Format: int64 */
                        pk: string;
                    };
                    sources: components["schemas"]["ProcessingSource"][];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    reason?: string;
                    alternative?: {
                        name: string;
                        reason?: string;
                    };
                } | {
                    /** @constant */
                    choice: "proposed_new";
                    name: string;
                    reason: string;
                    sources: components["schemas"]["ProcessingSource"][];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                };
                mpn: string;
                sources: components["schemas"]["ProcessingSource"][];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
            } | null;
            supplier: {
                company: {
                    /** @constant */
                    choice: "existing";
                    reference: {
                        observation_id: string;
                        target_context_id: string;
                        /** @constant */
                        model: "company";
                        /** Format: int64 */
                        pk: string;
                    };
                    sources: components["schemas"]["ProcessingSource"][];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    reason?: string;
                    alternative?: {
                        name: string;
                        reason?: string;
                    };
                } | {
                    /** @constant */
                    choice: "proposed_new";
                    name: string;
                    reason: string;
                    sources: components["schemas"]["ProcessingSource"][];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                };
                sku: string | null;
                price: {
                    amount: string;
                    currency: string;
                } | null;
                sources: components["schemas"]["ProcessingSource"][];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
            } | null;
            description: {
                text: string;
                sources: components["schemas"]["ProcessingSource"][];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
            } | null;
        };
        ExamineIdentityV2: {
            /** @constant */
            schema_version: "examine-identity/2";
            subject_id: string;
            summary: string;
            relies_on: components["schemas"]["ProcessingReliance"];
            sources: components["schemas"]["ProcessingSource"][];
            markings: {
                observation_id: string;
                text: string[];
            }[];
            candidates: {
                mpn?: string;
                manufacturer?: string;
                type?: string;
                description?: string;
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                reason?: string;
                sources: ({
                    /** @constant */
                    kind: "evidence_observation";
                    evidence_observation_id: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    version_id: string;
                } | {
                    /** @constant */
                    kind: "note";
                    note_id: string;
                } | {
                    /** @constant */
                    kind: "inbox_item";
                    inbox_item_id: string;
                })[];
            }[];
            maker?: {
                name: string;
                logo_id?: string;
                method: "text" | "logo" | "logo_match" | "inferred";
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                sources: ({
                    /** @constant */
                    kind: "evidence_observation";
                    evidence_observation_id: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    version_id: string;
                } | {
                    /** @constant */
                    kind: "note";
                    note_id: string;
                } | {
                    /** @constant */
                    kind: "inbox_item";
                    inbox_item_id: string;
                })[];
            };
            nsn?: {
                value: string;
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                sources: ({
                    /** @constant */
                    kind: "evidence_observation";
                    evidence_observation_id: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    version_id: string;
                } | {
                    /** @constant */
                    kind: "note";
                    note_id: string;
                } | {
                    /** @constant */
                    kind: "inbox_item";
                    inbox_item_id: string;
                })[];
            };
            undetermined?: {
                mpn?: {
                    why: string;
                };
                manufacturer?: {
                    why: string;
                };
            };
            questions?: {
                mpn?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
                manufacturer?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
            };
            match_notes?: components["schemas"]["MatchNote"][];
        };
        ExamineFactsV1: {
            /** @constant */
            schema_version: "examine-facts/1";
            subject_id: string;
            summary: string;
            relies_on: components["schemas"]["ProcessingReliance"];
            sources: components["schemas"]["ProcessingSource"][];
            quantity?: {
                value: string;
                basis: string;
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                sources: ({
                    /** @constant */
                    kind: "evidence_observation";
                    evidence_observation_id: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    version_id: string;
                } | {
                    /** @constant */
                    kind: "note";
                    note_id: string;
                } | {
                    /** @constant */
                    kind: "inbox_item";
                    inbox_item_id: string;
                })[];
                alternatives?: {
                    value: string;
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    sources: ({
                        /** @constant */
                        kind: "evidence_observation";
                        evidence_observation_id: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        version_id: string;
                    } | {
                        /** @constant */
                        kind: "note";
                        note_id: string;
                    } | {
                        /** @constant */
                        kind: "inbox_item";
                        inbox_item_id: string;
                    })[];
                }[];
                why?: string;
                question?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
            } | {
                /** @constant */
                determined: false;
                why: string;
                question?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
            };
            packaging?: {
                value: {
                    kind: string;
                    seal: "sealed" | "opened" | "unknown";
                };
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                sources?: ({
                    /** @constant */
                    kind: "evidence_observation";
                    evidence_observation_id: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    version_id: string;
                } | {
                    /** @constant */
                    kind: "note";
                    note_id: string;
                } | {
                    /** @constant */
                    kind: "inbox_item";
                    inbox_item_id: string;
                })[];
                alternatives?: {
                    value: {
                        kind: string;
                        seal: "sealed" | "opened" | "unknown";
                    };
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    sources: ({
                        /** @constant */
                        kind: "evidence_observation";
                        evidence_observation_id: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        version_id: string;
                    } | {
                        /** @constant */
                        kind: "note";
                        note_id: string;
                    } | {
                        /** @constant */
                        kind: "inbox_item";
                        inbox_item_id: string;
                    })[];
                }[];
                why?: string;
                question?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
            } | {
                /** @constant */
                determined: false;
                why: string;
                question?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
            };
            date_code?: {
                value: string;
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                sources?: ({
                    /** @constant */
                    kind: "evidence_observation";
                    evidence_observation_id: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    version_id: string;
                } | {
                    /** @constant */
                    kind: "note";
                    note_id: string;
                } | {
                    /** @constant */
                    kind: "inbox_item";
                    inbox_item_id: string;
                })[];
                alternatives?: {
                    value: string;
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    sources: ({
                        /** @constant */
                        kind: "evidence_observation";
                        evidence_observation_id: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        version_id: string;
                    } | {
                        /** @constant */
                        kind: "note";
                        note_id: string;
                    } | {
                        /** @constant */
                        kind: "inbox_item";
                        inbox_item_id: string;
                    })[];
                }[];
                why?: string;
                question?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
            } | {
                /** @constant */
                determined: false;
                why: string;
                question?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
            };
            condition?: {
                value: string;
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                sources?: ({
                    /** @constant */
                    kind: "evidence_observation";
                    evidence_observation_id: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    version_id: string;
                } | {
                    /** @constant */
                    kind: "note";
                    note_id: string;
                } | {
                    /** @constant */
                    kind: "inbox_item";
                    inbox_item_id: string;
                })[];
                alternatives?: {
                    value: string;
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    sources: ({
                        /** @constant */
                        kind: "evidence_observation";
                        evidence_observation_id: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        version_id: string;
                    } | {
                        /** @constant */
                        kind: "note";
                        note_id: string;
                    } | {
                        /** @constant */
                        kind: "inbox_item";
                        inbox_item_id: string;
                    })[];
                }[];
                why?: string;
                question?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
            } | {
                /** @constant */
                determined: false;
                why: string;
                question?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
            };
            nos_signals?: {
                value: string[];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                sources?: ({
                    /** @constant */
                    kind: "evidence_observation";
                    evidence_observation_id: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    version_id: string;
                } | {
                    /** @constant */
                    kind: "note";
                    note_id: string;
                } | {
                    /** @constant */
                    kind: "inbox_item";
                    inbox_item_id: string;
                })[];
                alternatives?: {
                    value: string[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    sources: ({
                        /** @constant */
                        kind: "evidence_observation";
                        evidence_observation_id: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        version_id: string;
                    } | {
                        /** @constant */
                        kind: "note";
                        note_id: string;
                    } | {
                        /** @constant */
                        kind: "inbox_item";
                        inbox_item_id: string;
                    })[];
                }[];
                why?: string;
                question?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
            } | {
                /** @constant */
                determined: false;
                why: string;
                question?: {
                    prompt: string;
                    figures?: {
                        source: {
                            /** @constant */
                            kind: "evidence_page";
                            evidence_id: string;
                            version_id: string;
                            page: number;
                        };
                        view: {
                            region: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            quarter_turns: number;
                            straighten_millidegrees: number;
                        };
                        marks?: ({
                            kind: "circle" | "ellipse" | "box" | "highlight";
                            geometry: {
                                x: number;
                                y: number;
                                width: number;
                                height: number;
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "arrow";
                            geometry: {
                                from: {
                                    x: number;
                                    y: number;
                                };
                                to: {
                                    x: number;
                                    y: number;
                                };
                            };
                            label?: string;
                        } | {
                            /** @constant */
                            kind: "label";
                            at: {
                                x: number;
                                y: number;
                            };
                            label: string;
                        })[];
                        caption: string;
                        why: string;
                    }[];
                    free_text: boolean;
                };
            };
        };
        ResearchIdentityV1: {
            /** @constant */
            schema_version: "research-identity/1";
            subject_id: string;
            summary: string;
            relies_on: components["schemas"]["ProcessingReliance"];
            sources: ({
                /** @constant */
                kind: "note";
                note_id: string;
                text_sha256: string;
            } | {
                /** @constant */
                kind: "media_version";
                evidence_id: string;
                version_id: string;
                sha256: string;
            } | components["schemas"]["WebPageSource"])[];
            resolution: "resolved" | "unresolved";
            mpn?: string;
            mpn_evidence?: {
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
            };
            manufacturer?: string;
            manufacturer_evidence?: {
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
            };
            aliases?: {
                value: string;
                kind: "mpn" | "manufacturer" | "nsn" | "ipn" | "sku" | "batch_code" | "house_number" | "packaging_code" | "distributor_code" | "cross_reference" | "alternate_marking";
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
            }[];
            cross_references?: {
                mpn: string;
                manufacturer?: string;
                relation: "equivalent" | "replacement" | "similar";
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
            }[];
            tried?: string[];
            match_notes?: components["schemas"]["MatchNote"][];
        };
        ResearchV1: {
            /** @constant */
            schema_version: "research/1";
            subject_id: string;
            summary: string;
            relies_on: components["schemas"]["ProcessingReliance"];
            sources: ({
                /** @constant */
                kind: "note";
                note_id: string;
                text_sha256: string;
            } | {
                /** @constant */
                kind: "media_version";
                evidence_id: string;
                version_id: string;
                sha256: string;
            } | components["schemas"]["WebPageSource"])[];
            category?: {
                /** @constant */
                choice: "existing";
                reference: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category";
                    /** Format: int64 */
                    pk: string;
                };
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                reason?: string;
                alternative?: {
                    name: string;
                    reason?: string;
                };
            } | {
                /** @constant */
                choice: "proposed_new";
                name: string;
                reason: string;
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
            };
            name?: {
                text: string;
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                alternatives?: {
                    value: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                }[];
            };
            type?: {
                text: string;
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                alternatives?: {
                    value: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                }[];
            };
            manufacturer?: {
                company: {
                    /** @constant */
                    choice: "existing";
                    reference: {
                        observation_id: string;
                        target_context_id: string;
                        /** @constant */
                        model: "company";
                        /** Format: int64 */
                        pk: string;
                    };
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    reason?: string;
                    alternative?: {
                        name: string;
                        reason?: string;
                    };
                } | {
                    /** @constant */
                    choice: "proposed_new";
                    name: string;
                    reason: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                };
                mpn: string;
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                alternatives?: {
                    value: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                }[];
            };
            description?: {
                text: string;
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                alternatives?: {
                    value: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                }[];
            };
            parameters?: {
                name: string;
                value: string;
                template: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "parameter_template";
                    /** Format: int64 */
                    pk: string;
                } | null;
                category_mapping: {
                    observation_id: string;
                    target_context_id: string;
                    /** @constant */
                    model: "category_parameter";
                    /** Format: int64 */
                    pk: string;
                } | null;
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                alternatives?: {
                    value: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                }[];
                chosen_because?: string;
                pages?: number[];
            }[];
            datasheet?: {
                url?: string;
                version?: {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                };
                pages?: number[];
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
            };
            notes?: {
                record: "part" | "stock" | "lot";
                text: string;
            }[];
            conflicts?: {
                field: string;
                values: string[];
                note?: string;
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
            }[];
            tags?: {
                /** @description The tag, with no comma. Use InvenTree’s own spelling for one it has. */
                name: string;
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
                /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                confidence: "high" | "medium" | "low";
                /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                reason?: string;
            }[];
            config_gaps?: {
                kind: "category" | "parameter_template" | "company";
                name: string;
                reason: string;
            }[];
            match_notes?: components["schemas"]["MatchNote"][];
        };
        ImagesV1: {
            /** @constant */
            schema_version: "images/1";
            subject_id: string;
            summary: string;
            relies_on: components["schemas"]["ProcessingReliance"];
            sources: components["schemas"]["ProcessingSource"][];
            images: {
                role: "part_image" | "stock_image" | "extra";
                recipe: {
                    /** @constant */
                    version: "bench-intake-view/2";
                    source_version_id: string;
                    source_digest: string;
                    page: number;
                    page_width: number;
                    page_height: number;
                    view: {
                        region: {
                            x: number;
                            y: number;
                            width: number;
                            height: number;
                        };
                        quarter_turns: number;
                        straighten_millidegrees: number;
                    };
                    light: {
                        white_balance: boolean;
                        contrast_clip_permille: number | null;
                        gamma_thousandths: number | null;
                        sharpen: boolean;
                    };
                };
                flags?: string[];
            }[];
        };
        StageProposal: components["schemas"]["ExamineIdentityV2"] | components["schemas"]["ExamineFactsV1"] | components["schemas"]["ResearchIdentityV1"] | components["schemas"]["ResearchV1"] | components["schemas"]["ImagesV1"];
        StagePublishedProposal: components["schemas"]["ExamineIdentityV2"] | components["schemas"]["ExamineFactsV1"] | components["schemas"]["ResearchIdentityV1"] | components["schemas"]["ResearchV1"];
        MatchNote: {
            kind: "alias" | "relation" | "negative";
            text: string;
            key?: {
                kind: "mpn" | "manufacturer" | "nsn" | "ipn" | "sku" | "batch_code" | "house_number" | "packaging_code" | "distributor_code" | "cross_reference" | "alternate_marking";
                value: string;
            };
            sources?: components["schemas"]["ProcessingSource"][];
        };
        WebPageSource: {
            /** @constant */
            kind: "web_page";
            url: string;
            title?: string;
            read_at?: string;
        };
        ProcessingSource: {
            /** @constant */
            kind: "note";
            note_id: string;
            text_sha256: string;
        } | {
            /** @constant */
            kind: "media_version";
            evidence_id: string;
            version_id: string;
            sha256: string;
        };
        ProcessingBlocker: "media_not_ready" | "media_input_capacity" | "worker_version_conflict" | "unsupported_processing_input" | "retained_evidence_required";
        ProcessingActivity: {
            jobs: {
                batch_id: string;
                job_id: string;
                attempt_id: string;
                state: components["schemas"]["ProcessingState"];
                input_current: boolean;
                blocked_code?: components["schemas"]["ProcessingBlocker"];
                /** @constant */
                parked?: true;
            }[];
            truncated: boolean;
        };
        ProcessingStage: "research" | "images";
        ProcessingState: "unclaimed" | "queued" | "running" | "waiting_for_user" | "waiting_for_login" | "waiting_for_capacity" | "ready" | "failed" | "cancelled" | "superseded" | "interrupted";
        ProcessingStart: {
            /** @constant */
            schema_version: "bench-intake-processing/1";
            /** Format: int64 */
            expected_capture_revision: string;
            subject_ids: string[];
            stages: components["schemas"]["ProcessingStage"][];
        };
        ProcessingCancellation: {
            /** Format: int64 */
            expected_revision: string;
            attempt_id?: string;
        };
        ProcessingAnswer: {
            /** @constant */
            schema_version: "bench-intake-answer/2";
            /** Format: int64 */
            expected_question_revision: string;
            /** Format: int64 */
            expected_capture_revision: string;
            attempt_id: string;
            input_sha256: string;
            steps: {
                step_id: string;
                value: components["schemas"]["QuestionStepValue"];
            }[];
        };
        ProcessingAnswerV2: components["schemas"]["ProcessingAnswer"];
        QuestionStepValue: {
            /** @constant */
            kind: "choice";
            option_id: string;
        } | {
            /** @constant */
            kind: "choice";
            other: string;
        } | {
            /** @constant */
            kind: "number";
            value: string;
            basis: "counted" | "estimated";
        } | {
            /** @constant */
            kind: "text";
            text: string;
        };
        QuestionStep: {
            id: string;
            prompt: string;
            assumption: string;
            answer: {
                /** @constant */
                kind: "choice";
                options: {
                    id: string;
                    label: string;
                    detail?: string;
                }[];
                other: boolean;
            } | {
                /** @constant */
                kind: "number";
                suggestions?: {
                    value: string;
                    detail?: string;
                }[];
            } | {
                /** @constant */
                kind: "text";
            };
        };
        ProcessingQuestion: {
            id: string;
            job_id: string;
            attempt_id: string;
            input_sha256: string;
            /** Format: int64 */
            revision: string;
            state: "open" | "answered" | "superseded";
            subject_id: string | null;
            asked_at?: string;
            answer?: components["schemas"]["ProcessingAnswerSummary"];
            session_history?: boolean;
            replaced_by?: string;
            /** @constant */
            blocks_approval?: true;
            /** Format: int64 */
            identity_revision?: string;
            closure?: {
                reason: "answered_by_change" | "invalid" | "redundant";
                note: string | null;
                closed_at: string;
            };
            /** @constant */
            schema_version: "bench-intake-question/2";
            fields: components["schemas"]["ProcessingField"][];
            title?: string;
            reason: string;
            steps: components["schemas"]["QuestionStep"][];
            figures?: {
                source: {
                    /** @constant */
                    kind: "evidence_page";
                    evidence_id: string;
                    version_id: string;
                    page: number;
                };
                view: {
                    region: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    quarter_turns: number;
                    straighten_millidegrees: number;
                };
                marks?: ({
                    kind: "circle" | "ellipse" | "box" | "highlight";
                    geometry: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    label?: string;
                } | {
                    /** @constant */
                    kind: "arrow";
                    geometry: {
                        from: {
                            x: number;
                            y: number;
                        };
                        to: {
                            x: number;
                            y: number;
                        };
                    };
                    label?: string;
                } | {
                    /** @constant */
                    kind: "label";
                    at: {
                        x: number;
                        y: number;
                    };
                    label: string;
                })[];
                caption: string;
                why: string;
                state: "ready" | "preparing" | "failed" | "removed";
                evidence_label?: string;
                document: boolean;
                page_width: number;
                page_height: number;
                sizes: {
                    size: "thumb" | "card" | "view" | "full";
                    width: number;
                    height: number;
                }[];
            }[];
        };
        ProcessingQuestionV2: components["schemas"]["ProcessingQuestion"];
        ProcessingAnswerSummary: {
            answer_id: string;
            answered_at: string;
            values: {
                step_id: string;
                prompt: string;
                text: string;
                truncated: boolean;
            }[];
            effects: ({
                /** @constant */
                kind: "quantity";
                lot_id: string;
                value: string;
                basis: "counted" | "estimated";
            } | {
                /** @constant */
                kind: "note";
                subject_id: string | null;
            })[];
            delivery?: components["schemas"]["AnswerDelivery"];
        } | {
            answered_at: string;
            /** @constant */
            values_omitted: true;
            delivery?: components["schemas"]["AnswerDelivery"];
        };
        AnswerDelivery: {
            state: "waiting" | "read";
            read_at: string | null;
        };
        ProcessingJob: {
            id: string;
            subject_id: string | null;
            stage: components["schemas"]["ProcessingStageV2"];
            /** Format: int64 */
            revision: string;
            state: components["schemas"]["ProcessingState"];
            attempt_id?: string;
            input_sha256?: string;
            /** Format: int64 */
            attempt_number?: string;
            qualification?: "fixture_only" | "native_unverified";
            can_cancel: boolean;
            blocked_code?: components["schemas"]["ProcessingBlocker"];
            /** @constant */
            parked?: true;
            session_state?: components["schemas"]["SessionState"];
            continuation?: {
                action: "message" | "queued" | "running" | "fresh" | "replaced" | "history" | "none";
                needs: ("resume_agents" | "unarchive" | "sign_in")[];
                waits_for?: ("match" | "identity" | "notices_settling")[];
                stopped?: "cancelled" | "failed" | "resume_unavailable" | "waiting_for_login";
                fresh_refusal?: "batch_archived" | "subject_retired" | "media_not_ready" | "media_input_capacity" | "session_not_replaceable" | "session_reap_pending" | "identity_waiting" | "match_waiting" | "agent_profile_retired" | "unsupported_processing_stage" | "agent_settings_required" | "retained_evidence_required" | "unsupported_processing_input" | "processing_input_capacity" | "processing_channel_unconfigured";
                lot?: {
                    standing: "held" | "departed";
                    via: {
                        job_id: string;
                        lot_id: string;
                    } | null;
                };
            };
            latest_status?: components["schemas"]["SessionLatestStatus"];
            start_fresh?: {
                /** @constant */
                allowed: true;
                settings_revision?: string | null;
            } | {
                /** @constant */
                allowed: false;
                reason: "batch_archived" | "subject_retired" | "media_not_ready" | "media_input_capacity" | "session_not_replaceable" | "session_reap_pending" | "identity_waiting" | "match_waiting" | "agent_profile_retired" | "unsupported_processing_stage" | "agent_settings_required" | "retained_evidence_required" | "unsupported_processing_input" | "processing_input_capacity" | "processing_channel_unconfigured";
                settings_revision?: string | null;
            };
            earlier_sessions?: number;
            chat_eligible?: boolean;
            proposals: {
                id: string;
                message_id: string;
                value: components["schemas"]["StageProposal"];
                category_check?: "checked" | "name_exists" | "unchecked";
                tag_checks?: ("checked" | "name_exists" | "unchecked")[];
                kept_from?: string;
                /** Format: int64 */
                kept_under?: string;
                patched_fields?: string[];
                currentness?: {
                    /** @constant */
                    state: "current";
                } | {
                    /** @constant */
                    state: "provisional";
                } | {
                    /** @constant */
                    state: "stale";
                    reason: "source_superseded" | "evidence_removed" | "answer_received" | "operator_correction" | "lot_regrouped" | "subject_retired";
                };
            }[];
            questions: components["schemas"]["ProcessingQuestion"][];
        };
        ProcessingSnapshot: {
            runner_status: "unconfigured" | "fixture_only" | "native_unverified";
            batch_id: string;
            /** Format: int64 */
            capture_revision: string;
            jobs: components["schemas"]["ProcessingJob"][];
            cursor: components["schemas"]["LiveCursor"];
            /** @constant */
            paused?: true;
            archived: boolean;
        };
        ProcessingReceipt: {
            batch_id: string;
            job_ids: string[];
            attempt_ids: string[];
        };
        ProcessingReceiptV2: {
            /** @constant */
            schema_version: "bench-intake-processing-receipt/2";
            batch_id: string;
            job_ids: string[];
            attempt_ids: string[];
        };
        ProcessingCommandReceipt: components["schemas"]["ProcessingReceipt"] | components["schemas"]["ProcessingReceiptV2"];
        ProcessingAnswerReceipt: {
            answer_id: string;
            question_id: string;
            attempt_id: string;
            /** Format: int64 */
            capture_revision: string;
            command_id: string;
        };
        FieldQuestion: {
            lot_id: string;
            field: "mpn" | "manufacturer" | "quantity" | "packaging" | "date_code" | "condition";
            prompt: string;
            read_as?: string[];
            step: components["schemas"]["QuestionStep"];
            figures?: {
                source: {
                    /** @constant */
                    kind: "evidence_page";
                    evidence_id: string;
                    version_id: string;
                    page: number;
                };
                view: {
                    region: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    quarter_turns: number;
                    straighten_millidegrees: number;
                };
                marks?: ({
                    kind: "circle" | "ellipse" | "box" | "highlight";
                    geometry: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    label?: string;
                } | {
                    /** @constant */
                    kind: "arrow";
                    geometry: {
                        from: {
                            x: number;
                            y: number;
                        };
                        to: {
                            x: number;
                            y: number;
                        };
                    };
                    label?: string;
                } | {
                    /** @constant */
                    kind: "label";
                    at: {
                        x: number;
                        y: number;
                    };
                    label: string;
                })[];
                caption: string;
                why: string;
                state: "ready" | "preparing" | "failed" | "removed";
                evidence_label?: string;
                document: boolean;
                page_width: number;
                page_height: number;
                sizes: {
                    size: "thumb" | "card" | "view" | "full";
                    width: number;
                    height: number;
                }[];
                proposal_id: string;
                index: number;
            }[];
            identity?: {
                options: {
                    value: string;
                    manufacturer?: string;
                }[];
                mpn?: string;
                manufacturer?: string;
            };
            basis: string;
        };
        FieldQuestions: {
            batch_id: string;
            /** Format: int64 */
            capture_revision: string;
            questions: components["schemas"]["FieldQuestion"][];
        };
        FieldAnswer: {
            lot_id: string;
            field: "quantity" | "packaging" | "date_code" | "condition";
            basis: string;
            /** Format: int64 */
            expected_capture_revision: string;
            answer: {
                /** @constant */
                kind: "choice";
                option_id: string;
            } | {
                /** @constant */
                kind: "number";
                value: string;
            } | {
                /** @constant */
                kind: "text";
                text: string;
            };
        };
        FieldQuestionChanged: {
            questions: components["schemas"]["FieldQuestion"][];
        };
        OperatorIssueSeverity: "blocking" | "warning";
        OperatorIssueDisposition: {
            id: string;
            reason: string;
            actor_id: string;
            created_at: string;
        };
        OperatorIssue: {
            code: string;
            severity: components["schemas"]["OperatorIssueSeverity"];
            message: string;
            subject_id: string | null;
            lot_id: string | null;
            run_id: string | null;
            dependency_digest: string | null;
            disposition: components["schemas"]["OperatorIssueDisposition"] | null;
        };
        OperatorReviewState: "unreviewed" | "reviewed" | "changed_after_review";
        OperatorLot: {
            lot_id: string;
            label: string;
            part_subject_id: string | null;
            shared_lot_ids: string[];
            review_state: components["schemas"]["OperatorReviewState"];
            approved: boolean;
            last_round?: {
                /** Format: int64 */
                round_number: string;
                run_id: string | null;
                outcome: "made" | "gone" | "kept" | "unknown" | "waiting" | "not_made";
                /** @constant */
                rejected?: true;
                refused_fields?: string[];
                conflict?: components["schemas"]["SupportedEffectConflict"];
                /** @constant */
                target_deleted?: true;
                ruled_out_by?: {
                    kind: components["schemas"]["SupportedEffectKind"];
                    /** @constant */
                    rejected?: true;
                    refused_fields?: string[];
                    conflict?: components["schemas"]["SupportedEffectConflict"];
                    /** @constant */
                    target_deleted?: true;
                };
                /** Format: int64 */
                key_owner?: string;
                existing_record?: {
                    /** Format: int64 */
                    pk: string;
                    value: string | null;
                };
                live: boolean;
                /** Format: int64 */
                stock_item?: string;
            };
            issues: components["schemas"]["OperatorIssue"][];
            predecessor_lot_ids: string[];
            excluded?: {
                reason: string;
                at: string;
            };
        };
        OperatorRetiredLot: {
            lot_id: string;
            label: string;
            action: "split" | "merge";
            /** Format: int64 */
            retired_revision: string;
            successor_lot_ids: string[];
        };
        OperatorInstruction: {
            group_id: string | null;
            /** Format: int64 */
            version: string;
            text: string;
            actor_id: string;
            created_at: string;
        };
        OperatorReview: {
            batch_id: string;
            /** Format: int64 */
            revision: string;
            lots: components["schemas"]["OperatorLot"][];
            retired_lots: components["schemas"]["OperatorRetiredLot"][];
            instructions: components["schemas"]["OperatorInstruction"][];
            cursor: components["schemas"]["LiveCursor"];
        };
        IssueDisposition: {
            /** Format: int64 */
            expected_batch_revision: string;
            subject_id: string;
            code: string;
            dependency_digest: string;
            reason: string;
        };
        BulkEdit: {
            /** Format: int64 */
            expected_revision: string;
            /** @constant */
            preview: true;
            lot_ids: string[];
            change: {
                quantity?: components["schemas"]["CaptureQuantity"];
                location?: components["schemas"]["CaptureLocation"];
            };
        } | {
            /** Format: int64 */
            expected_revision: string;
            /** @constant */
            preview: false;
            previewed: components["schemas"]["OperatorImpact"];
            lot_ids: string[];
            change: {
                quantity?: components["schemas"]["CaptureQuantity"];
                location?: components["schemas"]["CaptureLocation"];
            };
        };
        OperatorImpact: {
            invalidated_review_subject_ids: string[];
            affected_lot_ids: string[];
            affected_part_ids: string[];
            stale_preparation_ids: string[];
            retired_lot_ids: string[];
            created_lots: {
                lot_id: string | null;
                label: string;
            }[];
            created_part: {
                part_id: string | null;
                label: string;
            } | null;
        };
        BulkEditResult: {
            status: "previewed" | "applied";
            /** Format: int64 */
            revision: string;
            impact: components["schemas"]["OperatorImpact"];
        };
        Restructure: {
            /** Format: int64 */
            expected_revision: string;
            /** @constant */
            preview: true;
            change: {
                /** @constant */
                kind: "split_lot";
                lot_id: string;
                children: {
                    label: string;
                    quantity: string;
                    observation_ids?: string[];
                }[];
            } | {
                /** @constant */
                kind: "merge_lots";
                lot_ids: string[];
                label: string;
                quantity: string;
                part_subject_id: string | null;
                /** @constant */
                confirm_same_physical_contribution: true;
            } | {
                /** @constant */
                kind: "move_lots";
                lot_ids: string[];
                destination: {
                    /** @constant */
                    kind: "existing";
                    part_subject_id: string;
                } | {
                    /** @constant */
                    kind: "new";
                    label: string;
                } | {
                    /** @constant */
                    kind: "none";
                };
            };
        } | {
            /** Format: int64 */
            expected_revision: string;
            /** @constant */
            preview: false;
            previewed: components["schemas"]["OperatorImpact"];
            change: {
                /** @constant */
                kind: "split_lot";
                lot_id: string;
                children: {
                    label: string;
                    quantity: string;
                    observation_ids?: string[];
                }[];
            } | {
                /** @constant */
                kind: "merge_lots";
                lot_ids: string[];
                label: string;
                quantity: string;
                part_subject_id: string | null;
                /** @constant */
                confirm_same_physical_contribution: true;
            } | {
                /** @constant */
                kind: "move_lots";
                lot_ids: string[];
                destination: {
                    /** @constant */
                    kind: "existing";
                    part_subject_id: string;
                } | {
                    /** @constant */
                    kind: "new";
                    label: string;
                } | {
                    /** @constant */
                    kind: "none";
                };
            };
        };
        RestructureResult: components["schemas"]["BulkEditResult"];
        InstructionEdit: {
            /** Format: int64 */
            expected_revision: string;
            group_id: string | null;
            text: string;
            base: string;
        };
        MediaRecipe: {
            /** @constant */
            version: "documentary-rotated-region/1";
            source_version_id: string;
            source_digest: string;
            page: number;
            source_width: number;
            source_height: number;
            center_x_micro: string;
            center_y_micro: string;
            width_micro: string;
            height_micro: string;
            rotation_millidegrees: number;
            output_width: number;
            output_height: number;
            aspect_ratio: {
                width: number;
                height: number;
            } | null;
        };
        MediaViewRecipe: {
            /** @constant */
            version: "bench-intake-view/1";
            source_version_id: string;
            source_digest: string;
            page: number;
            page_width: number;
            page_height: number;
            view: {
                region: {
                    x: number;
                    y: number;
                    width: number;
                    height: number;
                };
                quarter_turns: number;
                straighten_millidegrees: number;
            };
        };
        MediaVersion: {
            id: string;
            evidence_id: string;
            kind: "original" | "derived";
            digest: string;
            byte_size: string;
            media_type: "image/jpeg" | "image/png" | "application/pdf" | "application/octet-stream";
            state: "queued" | "ready" | "unsupported" | "encrypted" | "malformed" | "limit_exceeded" | "interrupted";
            decoder_build: string | null;
            recipe: (components["schemas"]["MediaRecipe"] | {
                /** @constant */
                version: "bench-intake-view/2";
                source_version_id: string;
                source_digest: string;
                page: number;
                page_width: number;
                page_height: number;
                view: {
                    region: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    quarter_turns: number;
                    straighten_millidegrees: number;
                };
                light: {
                    white_balance: boolean;
                    contrast_clip_permille: number | null;
                    gamma_thousandths: number | null;
                    sharpen: boolean;
                };
            } | {
                /** @constant */
                version: "pdf-page-extract/1";
                source_version_id: string;
                source_digest: string;
                first_page: number;
                last_page: number;
            }) | null;
            pages: {
                page: number;
                width: number;
                height: number;
                preview_id: string;
                sizes: {
                    size: "thumb" | "card" | "view" | "full";
                    width: number;
                    height: number;
                }[];
            }[];
        };
        MediaSnapshot: {
            batch_id: string;
            /** Format: int64 */
            revision: string;
            evidence: {
                id: string;
                label: string;
                fetched_from?: {
                    url: string;
                    fetched_at: string;
                };
                group_id: string | null;
                linked_subject_ids: string[];
                note?: {
                    id: string;
                    /** Format: int64 */
                    version: string;
                    text: string;
                    actor_id: string;
                    created_at: string;
                };
                versions: components["schemas"]["MediaVersion"][];
                pinned_by?: {
                    approval_id: string;
                    approved_at: string;
                };
                lot_ids?: string[];
                sole_evidence_lot_ids?: string[];
                selected_attachment_of?: {
                    subject_id: string;
                    destination: "lot_attachment" | "part_attachment";
                }[];
            }[];
            removed?: {
                id: string;
                label: string;
                preview_id: string | null;
                /** Format: int64 */
                removed_revision: string;
                removed_at: string;
                position: number;
                removed_versions: {
                    id: string;
                    kind: "original" | "derived";
                    media_type: "image/jpeg" | "image/png" | "application/pdf" | "application/octet-stream";
                }[];
            }[];
            attachments: {
                id: string;
                subject_id: string;
                mode: "selected" | "declined" | "unset";
                version_id: string | null;
                destination: "lot_attachment" | "part_attachment";
            }[];
            groups: {
                id: string;
                label: string;
                note?: {
                    id: string;
                    /** Format: int64 */
                    version: string;
                    text: string;
                    actor_id: string;
                    created_at: string;
                };
            }[];
            derivations: {
                id: string;
                evidence_id: string;
                recipe: components["schemas"]["MediaRecipe"] | {
                    /** @constant */
                    version: "bench-intake-view/2";
                    source_version_id: string;
                    source_digest: string;
                    page: number;
                    page_width: number;
                    page_height: number;
                    view: {
                        region: {
                            x: number;
                            y: number;
                            width: number;
                            height: number;
                        };
                        quarter_turns: number;
                        straighten_millidegrees: number;
                    };
                    light: {
                        white_balance: boolean;
                        contrast_clip_permille: number | null;
                        gamma_thousandths: number | null;
                        sharpen: boolean;
                    };
                } | {
                    /** @constant */
                    version: "pdf-page-extract/1";
                    source_version_id: string;
                    source_digest: string;
                    first_page: number;
                    last_page: number;
                };
                state: "queued" | "ready" | "unsupported" | "encrypted" | "malformed" | "limit_exceeded" | "interrupted";
                version_id: string | null;
                extract_failure?: "page_range_out_of_bounds" | "pdf_encrypted" | "pdf_malformed" | "pdf_too_many_pages" | "extract_too_large";
            }[];
        };
        MediaReceipt: {
            /** @constant */
            status: "retained";
            batch_id: string;
            evidence_id: string;
            version: components["schemas"]["MediaVersion"];
        };
        MediaEdit: {
            /** Format: int64 */
            expected_revision: string;
            change: {
                /** @constant */
                kind: "group";
                label: string;
            } | {
                /** @constant */
                kind: "rename_group";
                group_id: string;
                label: string;
            } | {
                /** @constant */
                kind: "ungroup";
                group_id: string;
            } | {
                /** @constant */
                kind: "move_many";
                evidence_ids: string[];
                group_id: string | null;
            } | {
                /** @constant */
                kind: "evidence_note";
                evidence_id: string;
                text: string;
            } | {
                /** @constant */
                kind: "move";
                evidence_id: string;
                group_id: string | null;
            } | {
                /** @constant */
                kind: "remove";
                evidence_ids: string[];
                confirmed_impact: {
                    lot_ids: string[];
                    sole_evidence_lot_ids: string[];
                    selected_attachment_of: {
                        subject_id: string;
                        destination: "lot_attachment" | "part_attachment";
                    }[];
                    cleared_image_lot_ids: string[];
                };
            } | {
                /** @constant */
                kind: "restore";
                evidence_ids: string[];
            } | {
                /** @constant */
                kind: "link";
                evidence_id: string;
                subject_id: string;
                linked: boolean;
            } | {
                /** @constant */
                kind: "derive";
                evidence_id: string;
                derivation_id?: string;
                recipe: components["schemas"]["MediaRecipe"] | {
                    /** @constant */
                    version: "pdf-page-extract/1";
                    source_version_id: string;
                    source_digest: string;
                    first_page: number;
                    last_page: number;
                };
            } | {
                /** @constant */
                kind: "select_attachment";
                subject_id: string;
                mode: "selected" | "declined" | "unset";
                version_id: string | null;
                destination: "lot_attachment" | "part_attachment";
            } | {
                /** @constant */
                kind: "select_images";
                subject_id: string;
                part_image: {
                    /** @constant */
                    version: "bench-intake-view/2";
                    source_version_id: string;
                    source_digest: string;
                    page: number;
                    page_width: number;
                    page_height: number;
                    view: {
                        region: {
                            x: number;
                            y: number;
                            width: number;
                            height: number;
                        };
                        quarter_turns: number;
                        straighten_millidegrees: number;
                    };
                    light: {
                        white_balance: boolean;
                        contrast_clip_permille: number | null;
                        gamma_thousandths: number | null;
                        sharpen: boolean;
                    };
                } | null;
                stock_images: {
                    /** @constant */
                    version: "bench-intake-view/2";
                    source_version_id: string;
                    source_digest: string;
                    page: number;
                    page_width: number;
                    page_height: number;
                    view: {
                        region: {
                            x: number;
                            y: number;
                            width: number;
                            height: number;
                        };
                        quarter_turns: number;
                        straighten_millidegrees: number;
                    };
                    light: {
                        white_balance: boolean;
                        contrast_clip_permille: number | null;
                        gamma_thousandths: number | null;
                        sharpen: boolean;
                    };
                }[];
            };
        };
        MediaDatasheetFetch: {
            lot_id: string;
            url: string;
        };
        MediaRemovalImpact: {
            evidence_ids: string[];
            lot_ids: string[];
            sole_evidence_lot_ids: string[];
            selected_attachment_of: {
                subject_id: string;
                destination: "lot_attachment" | "part_attachment";
            }[];
            cleared_image_lot_ids: string[];
        };
        LiveCursor: {
            stream_id: string;
            /** Format: int64 */
            sequence: string;
        };
        LiveReadyCursor: {
            stream_id: string;
            /** Format: int64 */
            sequence: string;
            batch_id: string;
        };
        LiveSubscribe: {
            /** @constant */
            type: "subscribe";
            /** @constant */
            protocol: "bench-intake-live/3";
            csrf_token: string;
            cursors: components["schemas"]["LiveCursor"][];
        };
        LiveFrame: {
            /** @constant */
            type: "ready";
            /** @constant */
            protocol: "bench-intake-live/3";
            cursors: components["schemas"]["LiveReadyCursor"][];
            truncated: boolean;
            history_id?: string;
        } | {
            /** @constant */
            type: "changed";
            /** @constant */
            protocol: "bench-intake-live/3";
            batch_id: string;
            stream_id: string;
            /** Format: int64 */
            sequence: string;
            /** @constant */
            reset: false;
            topics: ("capture" | "media" | "processing" | "review" | "sessions" | "status")[];
            progress_count: number;
            status_covered: boolean;
        } | {
            /** @constant */
            type: "changed";
            /** @constant */
            protocol: "bench-intake-live/3";
            batch_id: string;
            stream_id: string;
            /** Format: int64 */
            sequence: string;
            /** @constant */
            reset: true;
            topics: ("capture" | "media" | "processing" | "review" | "sessions" | "status")[];
            progress_count: number;
            status_covered: boolean;
        } | {
            /** @constant */
            type: "progress";
            /** @constant */
            protocol: "bench-intake-live/3";
            batch_id: string;
            stream_id: string;
            /** Format: int64 */
            sequence: string;
            session_id: string;
            status: {
                /** Format: int64 */
                seq: string;
                text: string;
                at: string;
            } | null;
            min_sort: components["schemas"]["SessionHistoryCursor"] | null;
            entries: {
                id: string;
                at: string;
                summary: string;
            }[];
        } | {
            /** @constant */
            type: "agent_settings";
            /** @constant */
            protocol: "bench-intake-live/3";
            /** Format: int64 */
            revision: string;
        } | {
            /** @constant */
            type: "heartbeat";
            /** @constant */
            protocol: "bench-intake-live/3";
        };
        Readiness: {
            /** @constant */
            status: "ready";
            /** @constant */
            api_version: "bench-intake-app/1";
            /** @constant */
            deployment: "restricted-local-development";
            identity: "development_key" | "inventree_login";
            web: "available" | "unavailable";
            media: "configured" | "disabled";
            /** @constant */
            updates: "websocket-with-polling-fallback";
            /** @constant */
            apply: "separately-supervised";
            apply_target: "owned_test" | "local_inventree" | "designated_server" | "none";
        };
        AgentEffort: string;
        AgentSelection: {
            provider: "codex" | "claude";
            authentication: "api_key" | "subscription";
            model: string;
            effort?: components["schemas"]["AgentEffort"];
        };
        AgentSettings: {
            /** Format: int64 */
            revision: string;
            providers: {
                claude: components["schemas"]["AgentProviderSettings"];
                codex: components["schemas"]["AgentProviderSettings"];
            };
            default_provider: ("codex" | "claude") | null;
            stage_selections: {
                examine?: components["schemas"]["AgentStageSelection"];
                research?: components["schemas"]["AgentStageSelection"];
                images?: components["schemas"]["AgentStageSelection"];
            };
            session_concurrency: number;
            lots_per_session: {
                research: number;
                images: number;
            };
            new_batch_instructions: string;
            stage_instructions: {
                examine?: string;
                research?: string;
                images?: string;
            };
            part_description_style: string;
            auto_tags_default: boolean;
            low_confidence: "provisional" | "holding";
            important_fields: ("quantity" | "packaging" | "date_code" | "condition")[];
            web: {
                public_pages: boolean;
                prefer_datasheets: boolean;
            };
        };
        AgentSettingsUpdate: {
            /** @constant */
            page_save: 1;
            credentials?: {
                claude?: {
                    subscription?: {
                        hold_id: string;
                    } | {
                        /** @constant */
                        remove: true;
                    };
                    api_key?: {
                        hold_id: string;
                    } | {
                        /** @constant */
                        remove: true;
                    };
                };
                codex?: {
                    subscription?: {
                        hold_id: string;
                    } | {
                        /** @constant */
                        remove: true;
                    };
                    api_key?: {
                        hold_id: string;
                    } | {
                        /** @constant */
                        remove: true;
                    };
                };
            };
            /** Format: int64 */
            expected_revision: string;
            save_id: string;
            providers: {
                claude: components["schemas"]["AgentProviderSettings"];
                codex: components["schemas"]["AgentProviderSettings"];
            };
            default_provider: ("codex" | "claude") | null;
            stage_selections: {
                examine?: components["schemas"]["AgentStageSelection"];
                research?: components["schemas"]["AgentStageSelection"];
                images?: components["schemas"]["AgentStageSelection"];
            };
            session_concurrency: number;
            lots_per_session: {
                research: number;
                images: number;
            };
            new_batch_instructions: string;
            stage_instructions: {
                examine?: string;
                research?: string;
                images?: string;
            };
            part_description_style: string;
            auto_tags_default: boolean;
            low_confidence: "provisional" | "holding";
            important_fields: ("quantity" | "packaging" | "date_code" | "condition")[];
            web: {
                public_pages: boolean;
                prefer_datasheets: boolean;
            };
        };
        AgentSettingsSaveReplay: {
            save_id: string;
            /** Format: int64 */
            revision: string;
            /** @constant */
            replayed: true;
        };
        AgentSettingsSaveResult: components["schemas"]["AgentSettings"] | components["schemas"]["AgentSettingsSaveReplay"];
        AgentProviderSettings: {
            enabled: boolean;
            authentication: "api_key" | "subscription";
            default_model: string;
            default_effort?: components["schemas"]["AgentEffort"];
        };
        AgentStageSelection: {
            provider: "codex" | "claude";
            model: string;
            effort?: components["schemas"]["AgentEffort"];
        };
        AgentSessionList: {
            sessions: {
                attempt_id: string;
                batch_id: string;
                job_id: string;
                subject_id: string | null;
                stage: components["schemas"]["ProcessingStageV2"];
                state: components["schemas"]["ProcessingState"];
                latest_on_job: boolean;
                attempt_number: number;
                selection: components["schemas"]["AgentSelection"] | null;
                settings_revision: string | null;
                queued_at: string;
                started_at: string | null;
                finished_at: string | null;
                state_since: string;
                native_session_id: string | null;
                actual_model: string | null;
                progress: "queued" | "starting" | "responding" | "settled";
                occupies_lane: boolean;
                session_state: components["schemas"]["SessionState"] | null;
                failure?: components["schemas"]["SessionFailureSummary"];
                continuation: {
                    action: "message" | "queued" | "running" | "fresh" | "replaced" | "history" | "none";
                    needs: ("resume_agents" | "unarchive" | "sign_in")[];
                    waits_for?: ("match" | "identity" | "notices_settling")[];
                    stopped?: "cancelled" | "failed" | "resume_unavailable" | "waiting_for_login";
                    fresh_refusal?: "batch_archived" | "subject_retired" | "media_not_ready" | "media_input_capacity" | "session_not_replaceable" | "session_reap_pending" | "identity_waiting" | "match_waiting" | "agent_profile_retired" | "unsupported_processing_stage" | "agent_settings_required" | "retained_evidence_required" | "unsupported_processing_input" | "processing_input_capacity" | "processing_channel_unconfigured";
                    lot?: {
                        standing: "held" | "departed";
                        via: {
                            job_id: string;
                            lot_id: string;
                        } | null;
                    };
                };
                latest_status: components["schemas"]["SessionLatestStatus"] | null;
                /** @constant */
                paused?: true;
                archived: boolean;
                runs_on: "agent_vm" | "host" | "fixture";
                web: {
                    public_pages: boolean;
                    prefer_datasheets: boolean;
                } | null;
                start_fresh: {
                    /** @constant */
                    allowed: true;
                    settings_revision?: string | null;
                } | {
                    /** @constant */
                    allowed: false;
                    reason: "batch_archived" | "subject_retired" | "media_not_ready" | "media_input_capacity" | "session_not_replaceable" | "session_reap_pending" | "identity_waiting" | "match_waiting" | "agent_profile_retired" | "unsupported_processing_stage" | "agent_settings_required" | "retained_evidence_required" | "unsupported_processing_input" | "processing_input_capacity" | "processing_channel_unconfigured";
                    settings_revision?: string | null;
                };
                earlier_attempts: {
                    attempt_id: string;
                    job_id: string;
                    number: number;
                    state: components["schemas"]["ProcessingState"];
                    session_state: components["schemas"]["SessionState"] | null;
                    queued_at: string;
                    ended_at?: string;
                    failure?: components["schemas"]["SessionFailureSummary"];
                    occupies_slot: boolean;
                }[];
                earlier_attempt_count: number;
                batch_title?: string;
                subject_label?: string | null;
                subject_live_lot?: boolean;
                lots?: {
                    job_id: string;
                    lot_id: string;
                    state: components["schemas"]["ProcessingState"];
                    membership: "active" | "released" | "finished" | "cancelled" | "failed";
                    held: boolean;
                    label?: string | null;
                    continuation: {
                        action: "message" | "queued" | "running" | "fresh" | "replaced" | "history" | "none";
                        needs: ("resume_agents" | "unarchive" | "sign_in")[];
                        waits_for?: ("match" | "identity" | "notices_settling")[];
                        stopped?: "cancelled" | "failed" | "resume_unavailable" | "waiting_for_login";
                        fresh_refusal?: "batch_archived" | "subject_retired" | "media_not_ready" | "media_input_capacity" | "session_not_replaceable" | "session_reap_pending" | "identity_waiting" | "match_waiting" | "agent_profile_retired" | "unsupported_processing_stage" | "agent_settings_required" | "retained_evidence_required" | "unsupported_processing_input" | "processing_input_capacity" | "processing_channel_unconfigured";
                        lot?: {
                            standing: "held" | "departed";
                            via: {
                                job_id: string;
                                lot_id: string;
                            } | null;
                        };
                    };
                }[];
            }[];
            filter: "needs_attention" | "working" | "waiting" | "queued" | "done_today" | "all";
            counts: {
                needs_attention: number;
                working: number;
                waiting: number;
                queued: number;
                done_today?: number;
                all: number;
            };
            totals: {
                slots_in_use: number;
                queued: number;
                waiting: number;
            };
            batches: {
                batch_id: string;
                archived: boolean;
                paused?: boolean;
                sessions: number;
                matching: number;
                first_started_at: string | null;
                title?: string;
            }[];
            /** @constant */
            batches_truncated?: true;
            paused_batch_ids: string[];
            /** @constant */
            paused_truncated?: true;
            next_before: components["schemas"]["AgentSessionCursor"] | null;
        };
        AgentSessionQuery: {
            before?: components["schemas"]["AgentSessionCursor"];
            filter?: "needs_attention" | "working" | "waiting" | "queued" | "done_today" | "all";
            batch_id?: string;
            day_start?: string;
            day_end?: string;
            /** @constant */
            include_display?: "true";
        };
        AgentSessionCursor: string;
        AgentPauseUpdate: {
            paused: boolean;
        };
        AgentPause: {
            batch_id: string;
            paused: boolean;
        };
        AgentPauseAll: {
            paused: boolean;
            batch_ids: string[];
        };
        InstructionDelivery: {
            sessions: number;
            woken: number;
        };
        AgentReadiness: {
            /** @constant */
            state: "ready";
        } | {
            /** @constant */
            state: "no_provider_can_run";
            reasons: {
                claude: "off" | "missing" | "signed_out" | "refused" | "turn_refused";
                codex: "off" | "missing" | "signed_out" | "refused" | "turn_refused";
            };
        } | {
            /** @constant */
            state: "default_cannot_run";
            provider: "codex" | "claude";
            reason: "off" | "missing" | "signed_out" | "refused" | "turn_refused";
        };
        ProviderStatus: {
            credentials?: {
                /** Format: int64 */
                settings_revision: string;
                claude: {
                    subscription?: string | null;
                    api_key: {
                        state: "saved" | "not_saved" | "refused" | "unknown";
                        version_id: string | null;
                        saved_at: string | null;
                        checked_at: string | null;
                    };
                };
                codex: {
                    subscription?: string | null;
                    api_key: {
                        state: "saved" | "not_saved" | "refused" | "unknown";
                        version_id: string | null;
                        saved_at: string | null;
                        checked_at: string | null;
                    };
                };
            };
            claude: {
                /** @constant */
                state: "saved";
                saved_at: string | null;
                checked_at: string;
                last_sign_in_failure: {
                    attempt_id: string;
                    failure_id: string;
                    failed_at: string;
                } | null;
            } | {
                /** @constant */
                state: "not_saved";
                checked_at: string;
                last_sign_in_failure: {
                    attempt_id: string;
                    failure_id: string;
                    failed_at: string;
                } | null;
            } | {
                /** @constant */
                state: "unknown";
                reason: "not_configured" | "worker_unavailable" | "vm_unreachable" | "service_unavailable" | "guest_outdated" | "busy" | "timeout" | "checking";
                last_sign_in_failure: {
                    attempt_id: string;
                    failure_id: string;
                    failed_at: string;
                } | null;
            };
            codex: {
                state: "signed_in" | "signed_out";
                checked_at: string;
                refreshing: boolean;
                last_sign_in_failure: {
                    attempt_id: string;
                    failure_id: string;
                    failed_at: string;
                } | null;
            } | {
                /** @constant */
                state: "unknown";
                reason: "not_configured" | "worker_unavailable" | "vm_unreachable" | "service_unavailable" | "guest_outdated" | "busy" | "timeout" | "checking";
                last_sign_in_failure: {
                    attempt_id: string;
                    failure_id: string;
                    failed_at: string;
                } | null;
            };
            read_at: string;
        };
        ProviderStatusQuery: {
            /** @constant */
            credentials?: "true";
        };
        ProviderSignInFailures: {
            claude: {
                attempt_id: string;
                failure_id: string;
                failed_at: string;
            } | null;
            codex: {
                attempt_id: string;
                failure_id: string;
                failed_at: string;
            } | null;
        };
        ProviderCheckParams: {
            provider: "claude" | "codex";
        };
        ProviderCheck: {
            authentication: "subscription" | "api_key";
            version_id: string;
        };
        ProviderCheckResult: {
            provider: "claude" | "codex";
            authentication: "subscription" | "api_key";
            version_id: string;
            result: "accepted" | "refused" | "missing" | "checking" | "unavailable";
        };
        CredentialCheck: {
            idempotency_key: string;
            /** @constant */
            provider: "claude";
            /** @constant */
            authentication: "subscription";
            token: string;
        } | {
            idempotency_key: string;
            /** @constant */
            provider: "claude";
            /** @constant */
            authentication: "api_key";
            key: string;
        } | {
            idempotency_key: string;
            /** @constant */
            provider: "codex";
            /** @constant */
            authentication: "api_key";
            key: string;
        };
        CredentialHold: {
            hold_id: string;
            provider: "claude" | "codex";
            authentication: "api_key" | "subscription";
            checked_at: string;
            expires_at: string;
            checked: "provider" | "shape_only";
            model_count: number | null;
            models: components["schemas"]["AgentCatalogModel"][] | null;
        };
        CredentialHolds: {
            holds: components["schemas"]["CredentialHold"][];
        };
        CredentialRelease: {
            idempotency_key: string;
            hold_id: string;
        };
        CredentialReleased: {
            hold_id: string;
            /** @constant */
            released: true;
        };
        CodexHoldCommand: {
            /** @constant */
            action: "start";
            idempotency_key: string;
        } | {
            /** @constant */
            action: "cancel";
            idempotency_key: string;
            login_id: string;
        };
        CodexHoldPoll: {
            idempotency_key: string;
            login_id: string;
        };
        CodexHoldStatus: {
            /** @constant */
            state: "held";
            hold: components["schemas"]["CredentialHold"];
        } | {
            /** @constant */
            state: "pending";
            login_id: string;
            verification_url: string;
            user_code: string;
        } | {
            state: "disconnected" | "denied";
        };
        CodexSignInCommandResult: {
            /** @constant */
            state: "pending";
            login_id: string;
            verification_url: string;
        } | {
            /** @constant */
            state: "disconnected";
            login_id?: string;
        };
        AgentCatalogModel: {
            id: string;
            name: string;
            older: boolean;
            default: boolean;
            efforts: components["schemas"]["AgentEffort"][];
            default_effort: components["schemas"]["AgentEffort"] | null;
            usable: boolean | null;
        };
        AgentProviderCatalog: {
            state: "current" | "reading" | "failed" | "stale_sign_in" | "not_listed" | "never_read";
            read_underway: boolean;
            authentication: "api_key" | "subscription";
            source: "cli" | "api" | null;
            read_in: "vm" | "host" | null;
            cli_version: string | null;
            read_at: string | null;
            attempted_at: string | null;
            failure: ("timeout" | "guest_outdated" | "vm_unreachable" | "signed_out" | "malformed" | "unavailable" | "not_listed") | null;
            builtin: boolean;
            models: components["schemas"]["AgentCatalogModel"][];
        };
        AgentModelCatalog: {
            claude: components["schemas"]["AgentProviderCatalog"];
            codex: components["schemas"]["AgentProviderCatalog"];
        };
        AgentModelCatalogRefresh: {
            provider: "codex" | "claude";
        };
        AgentModelCatalogRefreshReceipt: {
            provider: "codex" | "claude";
            authentication: "api_key" | "subscription";
            stale_sign_in: boolean;
        };
        BatchDefaultRecord: {
            /** Format: int64 */
            pk: string;
            label: string | null;
            status: "found" | "not_found" | "unavailable";
        };
        BatchDefaults: {
            /** Format: int64 */
            revision: string;
            location: components["schemas"]["BatchDefaultRecord"] | null;
            supplier: components["schemas"]["BatchDefaultRecord"] | null;
        };
        BatchDefaultsUpdate: {
            /** Format: int64 */
            expected_revision: string;
            location_pk: string | null;
            supplier_pk: string | null;
        };
        CaptureCreationNotice: {
            field: "location" | "supplier";
            code: "default_not_found" | "default_unavailable";
        };
        BatchActivity: {
            entries: {
                job_id: string;
                stage: components["schemas"]["ProcessingStageV2"];
                subject_id: string | null;
                entry: {
                    id: string;
                    at: string;
                    summary: string;
                    links: ({
                        /** @constant */
                        kind: "lot";
                        lot_id: string;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "map";
                        lot_id?: string;
                        observation_id?: string;
                    } | {
                        /** @constant */
                        kind: "capture_evidence";
                        evidence_id: string;
                        version_id: string;
                        page: number;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "record";
                        part_subject_id: string;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        subject_id: string | null;
                        evidence_id?: string;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "question";
                        question_id: string;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "failure";
                        attempt_id: string;
                        failure_id: string;
                    } | {
                        /** @constant */
                        kind: "external_url";
                        url: string;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "gone";
                        target: "lot" | "evidence" | "observation" | "question" | "note";
                        label: string;
                    })[];
                    /** @constant */
                    who: "agent";
                    attempt: number;
                    details: {
                        /** @constant */
                        kind: "status";
                        text: string;
                    } | {
                        /** @constant */
                        kind: "observation";
                        current: {
                            id: string;
                            evidence_id: string;
                            evidence_version_id: string;
                            page: number;
                            region: components["schemas"]["EvidenceRegion"];
                            readings: components["schemas"]["EvidenceReadings"];
                            visible_count: number | null;
                            status: "active" | "suggested";
                            lot_id: string | null;
                            authorship: {
                                origin: "agent" | "operator";
                                operator_edited: boolean;
                            };
                        } | null;
                    } | {
                        /** @constant */
                        kind: "lot";
                        lot: {
                            id: string;
                            label: string;
                            retired: boolean;
                            operator_edited: boolean;
                            observations: {
                                id: string;
                                evidence_id: string;
                                evidence_version_id: string;
                                page: number;
                                region: components["schemas"]["EvidenceRegion"];
                                readings: components["schemas"]["EvidenceReadings"];
                                visible_count: number | null;
                                status: "active" | "suggested";
                                lot_id: string | null;
                                authorship: {
                                    origin: "agent" | "operator";
                                    operator_edited: boolean;
                                };
                            }[];
                            selected_quantity: components["schemas"]["CaptureQuantity"];
                            estimate: {
                                quantity: string;
                                basis: string;
                            } | null;
                            part_subject_id: string | null;
                        } | null;
                        /** @constant */
                        current: true;
                        outcome: components["schemas"]["LotFormingOutcome"] | null;
                        separation_reason: string | null;
                        not_retained: "separation_reason"[];
                    } | {
                        /** @constant */
                        kind: "regroup";
                        moves?: components["schemas"]["RegroupMove"][];
                        lot_ids: string[];
                    } | {
                        /** @constant */
                        kind: "proposal";
                        proposal_id: string;
                        proposal: components["schemas"]["StageProposal"];
                        category_check?: "checked" | "name_exists" | "unchecked";
                        tag_checks?: ("checked" | "name_exists" | "unchecked")[];
                        kept_from?: string;
                        /** Format: int64 */
                        kept_under?: string;
                        patched_fields?: string[];
                        currentness: {
                            /** @constant */
                            state: "current";
                        } | {
                            /** @constant */
                            state: "provisional";
                            question_ids: string[];
                        } | {
                            /** @constant */
                            state: "stale";
                            reason: "source_superseded" | "evidence_removed" | "answer_received" | "operator_correction" | "lot_regrouped" | "subject_retired";
                        };
                        cited_observations: {
                            id: string;
                            /** Format: int64 */
                            revision: string;
                            region: components["schemas"]["EvidenceRegion"];
                            readings: components["schemas"]["EvidenceReadings"];
                        }[];
                    } | {
                        /** @constant */
                        kind: "question";
                        question_id: string;
                        question: components["schemas"]["SessionAskArgsV2"];
                        state: "open" | "answered" | "superseded";
                        /** Format: int64 */
                        identity_revision?: string;
                        closure?: {
                            reason: "answered_by_change" | "invalid" | "redundant";
                            note: string | null;
                            closed_at: string;
                        };
                    } | {
                        /** @constant */
                        kind: "reply";
                        inbox_item_id: string;
                        text: string;
                    } | {
                        /** @constant */
                        kind: "photo_view";
                        view: components["schemas"]["SessionPhotoView"];
                        crop: {
                            attempt_id: string;
                            /** Format: int64 */
                            seq: string;
                            sizes: {
                                size: "thumb" | "card" | "view" | "full";
                                width: number;
                                height: number;
                            }[];
                        } | null;
                    } | {
                        /** @constant */
                        kind: "web_read";
                        url: string;
                        title?: string;
                        read_at?: string;
                        proposal_entry_id: string;
                    } | {
                        /** @constant */
                        kind: "answer";
                        answer: components["schemas"]["SessionAnswerPayload"];
                        effects: ({
                            /** @constant */
                            kind: "quantity";
                            lot_id: string;
                            value: string;
                            basis: "counted" | "estimated";
                        } | {
                            /** @constant */
                            kind: "note";
                            subject_id: string | null;
                        })[];
                    } | {
                        /** @constant */
                        kind: "chat";
                        text: string;
                    } | {
                        /** @constant */
                        kind: "instruction";
                        instruction_id: string;
                        text: string;
                        group_id: string | null;
                        saved_at: string | null;
                        relayed: boolean;
                    } | {
                        /** @constant */
                        kind: "evidence";
                        evidence_id: string;
                        version_id: string;
                        restored: boolean;
                    } | {
                        /** @constant */
                        kind: "revision";
                        fields: components["schemas"]["ProcessingField"][];
                        reason: string;
                        revision_source: {
                            /** @constant */
                            kind: "operator";
                            actor_id: string;
                        } | {
                            /** @constant */
                            kind: "session";
                            stage: components["schemas"]["ProcessingStageV2"];
                            attempt_id: string;
                        } | {
                            /** @constant */
                            kind: "match";
                        } | {
                            /** @constant */
                            kind: "app";
                        };
                        change_kinds: ("field" | "reading" | "reading_in_brief" | "answer" | "answer_in_brief" | "region" | "count" | "same_item" | "observation" | "evidence" | "proposal" | "match" | "match_hold" | "identity_hold" | "open_question" | "open_flag" | "lot_left" | "identity" | "override" | "value")[];
                    };
                } | {
                    id: string;
                    at: string;
                    summary: string;
                    links: ({
                        /** @constant */
                        kind: "lot";
                        lot_id: string;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "map";
                        lot_id?: string;
                        observation_id?: string;
                    } | {
                        /** @constant */
                        kind: "capture_evidence";
                        evidence_id: string;
                        version_id: string;
                        page: number;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "record";
                        part_subject_id: string;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        subject_id: string | null;
                        evidence_id?: string;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "question";
                        question_id: string;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "failure";
                        attempt_id: string;
                        failure_id: string;
                    } | {
                        /** @constant */
                        kind: "external_url";
                        url: string;
                        label: string;
                    } | {
                        /** @constant */
                        kind: "gone";
                        target: "lot" | "evidence" | "observation" | "question" | "note";
                        label: string;
                    })[];
                    who: "operator" | "app";
                    read: boolean;
                    /** @constant */
                    delivered?: true;
                    undelivered?: "not_delivered" | "unconfirmed";
                    moved_from?: string;
                    moved_to?: string | null;
                    details: {
                        /** @constant */
                        kind: "status";
                        text: string;
                    } | {
                        /** @constant */
                        kind: "observation";
                        current: {
                            id: string;
                            evidence_id: string;
                            evidence_version_id: string;
                            page: number;
                            region: components["schemas"]["EvidenceRegion"];
                            readings: components["schemas"]["EvidenceReadings"];
                            visible_count: number | null;
                            status: "active" | "suggested";
                            lot_id: string | null;
                            authorship: {
                                origin: "agent" | "operator";
                                operator_edited: boolean;
                            };
                        } | null;
                    } | {
                        /** @constant */
                        kind: "lot";
                        lot: {
                            id: string;
                            label: string;
                            retired: boolean;
                            operator_edited: boolean;
                            observations: {
                                id: string;
                                evidence_id: string;
                                evidence_version_id: string;
                                page: number;
                                region: components["schemas"]["EvidenceRegion"];
                                readings: components["schemas"]["EvidenceReadings"];
                                visible_count: number | null;
                                status: "active" | "suggested";
                                lot_id: string | null;
                                authorship: {
                                    origin: "agent" | "operator";
                                    operator_edited: boolean;
                                };
                            }[];
                            selected_quantity: components["schemas"]["CaptureQuantity"];
                            estimate: {
                                quantity: string;
                                basis: string;
                            } | null;
                            part_subject_id: string | null;
                        } | null;
                        /** @constant */
                        current: true;
                        outcome: components["schemas"]["LotFormingOutcome"] | null;
                        separation_reason: string | null;
                        not_retained: "separation_reason"[];
                    } | {
                        /** @constant */
                        kind: "regroup";
                        moves?: components["schemas"]["RegroupMove"][];
                        lot_ids: string[];
                    } | {
                        /** @constant */
                        kind: "proposal";
                        proposal_id: string;
                        proposal: components["schemas"]["StageProposal"];
                        category_check?: "checked" | "name_exists" | "unchecked";
                        tag_checks?: ("checked" | "name_exists" | "unchecked")[];
                        kept_from?: string;
                        /** Format: int64 */
                        kept_under?: string;
                        patched_fields?: string[];
                        currentness: {
                            /** @constant */
                            state: "current";
                        } | {
                            /** @constant */
                            state: "provisional";
                            question_ids: string[];
                        } | {
                            /** @constant */
                            state: "stale";
                            reason: "source_superseded" | "evidence_removed" | "answer_received" | "operator_correction" | "lot_regrouped" | "subject_retired";
                        };
                        cited_observations: {
                            id: string;
                            /** Format: int64 */
                            revision: string;
                            region: components["schemas"]["EvidenceRegion"];
                            readings: components["schemas"]["EvidenceReadings"];
                        }[];
                    } | {
                        /** @constant */
                        kind: "question";
                        question_id: string;
                        question: components["schemas"]["SessionAskArgsV2"];
                        state: "open" | "answered" | "superseded";
                        /** Format: int64 */
                        identity_revision?: string;
                        closure?: {
                            reason: "answered_by_change" | "invalid" | "redundant";
                            note: string | null;
                            closed_at: string;
                        };
                    } | {
                        /** @constant */
                        kind: "reply";
                        inbox_item_id: string;
                        text: string;
                    } | {
                        /** @constant */
                        kind: "photo_view";
                        view: components["schemas"]["SessionPhotoView"];
                        crop: {
                            attempt_id: string;
                            /** Format: int64 */
                            seq: string;
                            sizes: {
                                size: "thumb" | "card" | "view" | "full";
                                width: number;
                                height: number;
                            }[];
                        } | null;
                    } | {
                        /** @constant */
                        kind: "web_read";
                        url: string;
                        title?: string;
                        read_at?: string;
                        proposal_entry_id: string;
                    } | {
                        /** @constant */
                        kind: "answer";
                        answer: components["schemas"]["SessionAnswerPayload"];
                        effects: ({
                            /** @constant */
                            kind: "quantity";
                            lot_id: string;
                            value: string;
                            basis: "counted" | "estimated";
                        } | {
                            /** @constant */
                            kind: "note";
                            subject_id: string | null;
                        })[];
                    } | {
                        /** @constant */
                        kind: "chat";
                        text: string;
                    } | {
                        /** @constant */
                        kind: "instruction";
                        instruction_id: string;
                        text: string;
                        group_id: string | null;
                        saved_at: string | null;
                        relayed: boolean;
                    } | {
                        /** @constant */
                        kind: "evidence";
                        evidence_id: string;
                        version_id: string;
                        restored: boolean;
                    } | {
                        /** @constant */
                        kind: "revision";
                        fields: components["schemas"]["ProcessingField"][];
                        reason: string;
                        revision_source: {
                            /** @constant */
                            kind: "operator";
                            actor_id: string;
                        } | {
                            /** @constant */
                            kind: "session";
                            stage: components["schemas"]["ProcessingStageV2"];
                            attempt_id: string;
                        } | {
                            /** @constant */
                            kind: "match";
                        } | {
                            /** @constant */
                            kind: "app";
                        };
                        change_kinds: ("field" | "reading" | "reading_in_brief" | "answer" | "answer_in_brief" | "region" | "count" | "same_item" | "observation" | "evidence" | "proposal" | "match" | "match_hold" | "identity_hold" | "open_question" | "open_flag" | "lot_left" | "identity" | "override" | "value")[];
                    };
                };
                agent_note: components["schemas"]["SessionLatestStatus"] | null;
            }[];
            stream_cursor: components["schemas"]["LiveCursor"];
        };
        BatchActivityQuery: {
            limit?: string;
        };
        SessionReplacement: {
            /** Format: int64 */
            expected_capture_revision: string;
            /** Format: int64 */
            expected_revision: string;
            attempt_id: string | null;
        };
        SessionLatestStatus: {
            text: string;
            at: string;
            /** Format: int64 */
            seq?: string;
        };
        SessionHistory: {
            session: {
                job_id: string;
                batch_id: string;
                stage: components["schemas"]["ProcessingStageV2"];
                subject_id: string | null;
                current_attempt_id: string;
                attempts: {
                    id: string;
                    number: number;
                    state: components["schemas"]["ProcessingState"];
                    session_state: components["schemas"]["SessionState"] | null;
                    queued_at: string;
                    ended?: {
                        at: string;
                        source: "transition" | "last_activity";
                    };
                    started_because: "first" | "after_failure" | null;
                    profile_id: string;
                    runs_on: "agent_vm" | "host" | "fixture";
                    selection: components["schemas"]["AgentSelection"] | null;
                    actual_model: string | null;
                    sent_effort?: components["schemas"]["AgentEffort"];
                    web: {
                        public_pages: boolean;
                        prefer_datasheets: boolean;
                    } | null;
                    failure?: components["schemas"]["SessionFailureSummary"];
                    continuation: {
                        action: "message" | "queued" | "running" | "fresh" | "replaced" | "history" | "none";
                        needs: ("resume_agents" | "unarchive" | "sign_in")[];
                        waits_for?: ("match" | "identity" | "notices_settling")[];
                        stopped?: "cancelled" | "failed" | "resume_unavailable" | "waiting_for_login";
                        fresh_refusal?: "batch_archived" | "subject_retired" | "media_not_ready" | "media_input_capacity" | "session_not_replaceable" | "session_reap_pending" | "identity_waiting" | "match_waiting" | "agent_profile_retired" | "unsupported_processing_stage" | "agent_settings_required" | "retained_evidence_required" | "unsupported_processing_input" | "processing_input_capacity" | "processing_channel_unconfigured";
                        lot?: {
                            standing: "held" | "departed";
                            via: {
                                job_id: string;
                                lot_id: string;
                            } | null;
                        };
                    };
                    lots?: {
                        job_id: string;
                        lot_id: string;
                        state: components["schemas"]["ProcessingState"];
                        membership: "active" | "released" | "finished" | "cancelled" | "failed";
                        held: boolean;
                        label?: string | null;
                        continuation: {
                            action: "message" | "queued" | "running" | "fresh" | "replaced" | "history" | "none";
                            needs: ("resume_agents" | "unarchive" | "sign_in")[];
                            waits_for?: ("match" | "identity" | "notices_settling")[];
                            stopped?: "cancelled" | "failed" | "resume_unavailable" | "waiting_for_login";
                            fresh_refusal?: "batch_archived" | "subject_retired" | "media_not_ready" | "media_input_capacity" | "session_not_replaceable" | "session_reap_pending" | "identity_waiting" | "match_waiting" | "agent_profile_retired" | "unsupported_processing_stage" | "agent_settings_required" | "retained_evidence_required" | "unsupported_processing_input" | "processing_input_capacity" | "processing_channel_unconfigured";
                            lot?: {
                                standing: "held" | "departed";
                                via: {
                                    job_id: string;
                                    lot_id: string;
                                } | null;
                            };
                        };
                    }[];
                }[];
                /** Format: int64 */
                inbox_acked_seq: string;
                start_fresh: {
                    /** @constant */
                    allowed: true;
                    settings_revision?: string | null;
                } | {
                    /** @constant */
                    allowed: false;
                    reason: "batch_archived" | "subject_retired" | "media_not_ready" | "media_input_capacity" | "session_not_replaceable" | "session_reap_pending" | "identity_waiting" | "match_waiting" | "agent_profile_retired" | "unsupported_processing_stage" | "agent_settings_required" | "retained_evidence_required" | "unsupported_processing_input" | "processing_input_capacity" | "processing_channel_unconfigured";
                    settings_revision?: string | null;
                };
            };
            entries: ({
                id: string;
                at: string;
                summary: string;
                links: ({
                    /** @constant */
                    kind: "lot";
                    lot_id: string;
                    label: string;
                } | {
                    /** @constant */
                    kind: "map";
                    lot_id?: string;
                    observation_id?: string;
                } | {
                    /** @constant */
                    kind: "capture_evidence";
                    evidence_id: string;
                    version_id: string;
                    page: number;
                    label: string;
                } | {
                    /** @constant */
                    kind: "record";
                    part_subject_id: string;
                    label: string;
                } | {
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    subject_id: string | null;
                    evidence_id?: string;
                    label: string;
                } | {
                    /** @constant */
                    kind: "question";
                    question_id: string;
                    label: string;
                } | {
                    /** @constant */
                    kind: "failure";
                    attempt_id: string;
                    failure_id: string;
                } | {
                    /** @constant */
                    kind: "external_url";
                    url: string;
                    label: string;
                } | {
                    /** @constant */
                    kind: "gone";
                    target: "lot" | "evidence" | "observation" | "question" | "note";
                    label: string;
                })[];
                /** @constant */
                who: "agent";
                attempt: number;
                details: {
                    /** @constant */
                    kind: "status";
                    text: string;
                } | {
                    /** @constant */
                    kind: "observation";
                    current: {
                        id: string;
                        evidence_id: string;
                        evidence_version_id: string;
                        page: number;
                        region: components["schemas"]["EvidenceRegion"];
                        readings: components["schemas"]["EvidenceReadings"];
                        visible_count: number | null;
                        status: "active" | "suggested";
                        lot_id: string | null;
                        authorship: {
                            origin: "agent" | "operator";
                            operator_edited: boolean;
                        };
                    } | null;
                } | {
                    /** @constant */
                    kind: "lot";
                    lot: {
                        id: string;
                        label: string;
                        retired: boolean;
                        operator_edited: boolean;
                        observations: {
                            id: string;
                            evidence_id: string;
                            evidence_version_id: string;
                            page: number;
                            region: components["schemas"]["EvidenceRegion"];
                            readings: components["schemas"]["EvidenceReadings"];
                            visible_count: number | null;
                            status: "active" | "suggested";
                            lot_id: string | null;
                            authorship: {
                                origin: "agent" | "operator";
                                operator_edited: boolean;
                            };
                        }[];
                        selected_quantity: components["schemas"]["CaptureQuantity"];
                        estimate: {
                            quantity: string;
                            basis: string;
                        } | null;
                        part_subject_id: string | null;
                    } | null;
                    /** @constant */
                    current: true;
                    outcome: components["schemas"]["LotFormingOutcome"] | null;
                    separation_reason: string | null;
                    not_retained: "separation_reason"[];
                } | {
                    /** @constant */
                    kind: "regroup";
                    moves?: components["schemas"]["RegroupMove"][];
                    lot_ids: string[];
                } | {
                    /** @constant */
                    kind: "proposal";
                    proposal_id: string;
                    proposal: components["schemas"]["StageProposal"];
                    category_check?: "checked" | "name_exists" | "unchecked";
                    tag_checks?: ("checked" | "name_exists" | "unchecked")[];
                    kept_from?: string;
                    /** Format: int64 */
                    kept_under?: string;
                    patched_fields?: string[];
                    currentness: {
                        /** @constant */
                        state: "current";
                    } | {
                        /** @constant */
                        state: "provisional";
                        question_ids: string[];
                    } | {
                        /** @constant */
                        state: "stale";
                        reason: "source_superseded" | "evidence_removed" | "answer_received" | "operator_correction" | "lot_regrouped" | "subject_retired";
                    };
                    cited_observations: {
                        id: string;
                        /** Format: int64 */
                        revision: string;
                        region: components["schemas"]["EvidenceRegion"];
                        readings: components["schemas"]["EvidenceReadings"];
                    }[];
                } | {
                    /** @constant */
                    kind: "question";
                    question_id: string;
                    question: components["schemas"]["SessionAskArgsV2"];
                    state: "open" | "answered" | "superseded";
                    /** Format: int64 */
                    identity_revision?: string;
                    closure?: {
                        reason: "answered_by_change" | "invalid" | "redundant";
                        note: string | null;
                        closed_at: string;
                    };
                } | {
                    /** @constant */
                    kind: "reply";
                    inbox_item_id: string;
                    text: string;
                } | {
                    /** @constant */
                    kind: "photo_view";
                    view: components["schemas"]["SessionPhotoView"];
                    crop: {
                        attempt_id: string;
                        /** Format: int64 */
                        seq: string;
                        sizes: {
                            size: "thumb" | "card" | "view" | "full";
                            width: number;
                            height: number;
                        }[];
                    } | null;
                } | {
                    /** @constant */
                    kind: "web_read";
                    url: string;
                    title?: string;
                    read_at?: string;
                    proposal_entry_id: string;
                } | {
                    /** @constant */
                    kind: "answer";
                    answer: components["schemas"]["SessionAnswerPayload"];
                    effects: ({
                        /** @constant */
                        kind: "quantity";
                        lot_id: string;
                        value: string;
                        basis: "counted" | "estimated";
                    } | {
                        /** @constant */
                        kind: "note";
                        subject_id: string | null;
                    })[];
                } | {
                    /** @constant */
                    kind: "chat";
                    text: string;
                } | {
                    /** @constant */
                    kind: "instruction";
                    instruction_id: string;
                    text: string;
                    group_id: string | null;
                    saved_at: string | null;
                    relayed: boolean;
                } | {
                    /** @constant */
                    kind: "evidence";
                    evidence_id: string;
                    version_id: string;
                    restored: boolean;
                } | {
                    /** @constant */
                    kind: "revision";
                    fields: components["schemas"]["ProcessingField"][];
                    reason: string;
                    revision_source: {
                        /** @constant */
                        kind: "operator";
                        actor_id: string;
                    } | {
                        /** @constant */
                        kind: "session";
                        stage: components["schemas"]["ProcessingStageV2"];
                        attempt_id: string;
                    } | {
                        /** @constant */
                        kind: "match";
                    } | {
                        /** @constant */
                        kind: "app";
                    };
                    change_kinds: ("field" | "reading" | "reading_in_brief" | "answer" | "answer_in_brief" | "region" | "count" | "same_item" | "observation" | "evidence" | "proposal" | "match" | "match_hold" | "identity_hold" | "open_question" | "open_flag" | "lot_left" | "identity" | "override" | "value")[];
                };
            } | {
                id: string;
                at: string;
                summary: string;
                links: ({
                    /** @constant */
                    kind: "lot";
                    lot_id: string;
                    label: string;
                } | {
                    /** @constant */
                    kind: "map";
                    lot_id?: string;
                    observation_id?: string;
                } | {
                    /** @constant */
                    kind: "capture_evidence";
                    evidence_id: string;
                    version_id: string;
                    page: number;
                    label: string;
                } | {
                    /** @constant */
                    kind: "record";
                    part_subject_id: string;
                    label: string;
                } | {
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    subject_id: string | null;
                    evidence_id?: string;
                    label: string;
                } | {
                    /** @constant */
                    kind: "question";
                    question_id: string;
                    label: string;
                } | {
                    /** @constant */
                    kind: "failure";
                    attempt_id: string;
                    failure_id: string;
                } | {
                    /** @constant */
                    kind: "external_url";
                    url: string;
                    label: string;
                } | {
                    /** @constant */
                    kind: "gone";
                    target: "lot" | "evidence" | "observation" | "question" | "note";
                    label: string;
                })[];
                who: "operator" | "app";
                read: boolean;
                /** @constant */
                delivered?: true;
                undelivered?: "not_delivered" | "unconfirmed";
                moved_from?: string;
                moved_to?: string | null;
                details: {
                    /** @constant */
                    kind: "status";
                    text: string;
                } | {
                    /** @constant */
                    kind: "observation";
                    current: {
                        id: string;
                        evidence_id: string;
                        evidence_version_id: string;
                        page: number;
                        region: components["schemas"]["EvidenceRegion"];
                        readings: components["schemas"]["EvidenceReadings"];
                        visible_count: number | null;
                        status: "active" | "suggested";
                        lot_id: string | null;
                        authorship: {
                            origin: "agent" | "operator";
                            operator_edited: boolean;
                        };
                    } | null;
                } | {
                    /** @constant */
                    kind: "lot";
                    lot: {
                        id: string;
                        label: string;
                        retired: boolean;
                        operator_edited: boolean;
                        observations: {
                            id: string;
                            evidence_id: string;
                            evidence_version_id: string;
                            page: number;
                            region: components["schemas"]["EvidenceRegion"];
                            readings: components["schemas"]["EvidenceReadings"];
                            visible_count: number | null;
                            status: "active" | "suggested";
                            lot_id: string | null;
                            authorship: {
                                origin: "agent" | "operator";
                                operator_edited: boolean;
                            };
                        }[];
                        selected_quantity: components["schemas"]["CaptureQuantity"];
                        estimate: {
                            quantity: string;
                            basis: string;
                        } | null;
                        part_subject_id: string | null;
                    } | null;
                    /** @constant */
                    current: true;
                    outcome: components["schemas"]["LotFormingOutcome"] | null;
                    separation_reason: string | null;
                    not_retained: "separation_reason"[];
                } | {
                    /** @constant */
                    kind: "regroup";
                    moves?: components["schemas"]["RegroupMove"][];
                    lot_ids: string[];
                } | {
                    /** @constant */
                    kind: "proposal";
                    proposal_id: string;
                    proposal: components["schemas"]["StageProposal"];
                    category_check?: "checked" | "name_exists" | "unchecked";
                    tag_checks?: ("checked" | "name_exists" | "unchecked")[];
                    kept_from?: string;
                    /** Format: int64 */
                    kept_under?: string;
                    patched_fields?: string[];
                    currentness: {
                        /** @constant */
                        state: "current";
                    } | {
                        /** @constant */
                        state: "provisional";
                        question_ids: string[];
                    } | {
                        /** @constant */
                        state: "stale";
                        reason: "source_superseded" | "evidence_removed" | "answer_received" | "operator_correction" | "lot_regrouped" | "subject_retired";
                    };
                    cited_observations: {
                        id: string;
                        /** Format: int64 */
                        revision: string;
                        region: components["schemas"]["EvidenceRegion"];
                        readings: components["schemas"]["EvidenceReadings"];
                    }[];
                } | {
                    /** @constant */
                    kind: "question";
                    question_id: string;
                    question: components["schemas"]["SessionAskArgsV2"];
                    state: "open" | "answered" | "superseded";
                    /** Format: int64 */
                    identity_revision?: string;
                    closure?: {
                        reason: "answered_by_change" | "invalid" | "redundant";
                        note: string | null;
                        closed_at: string;
                    };
                } | {
                    /** @constant */
                    kind: "reply";
                    inbox_item_id: string;
                    text: string;
                } | {
                    /** @constant */
                    kind: "photo_view";
                    view: components["schemas"]["SessionPhotoView"];
                    crop: {
                        attempt_id: string;
                        /** Format: int64 */
                        seq: string;
                        sizes: {
                            size: "thumb" | "card" | "view" | "full";
                            width: number;
                            height: number;
                        }[];
                    } | null;
                } | {
                    /** @constant */
                    kind: "web_read";
                    url: string;
                    title?: string;
                    read_at?: string;
                    proposal_entry_id: string;
                } | {
                    /** @constant */
                    kind: "answer";
                    answer: components["schemas"]["SessionAnswerPayload"];
                    effects: ({
                        /** @constant */
                        kind: "quantity";
                        lot_id: string;
                        value: string;
                        basis: "counted" | "estimated";
                    } | {
                        /** @constant */
                        kind: "note";
                        subject_id: string | null;
                    })[];
                } | {
                    /** @constant */
                    kind: "chat";
                    text: string;
                } | {
                    /** @constant */
                    kind: "instruction";
                    instruction_id: string;
                    text: string;
                    group_id: string | null;
                    saved_at: string | null;
                    relayed: boolean;
                } | {
                    /** @constant */
                    kind: "evidence";
                    evidence_id: string;
                    version_id: string;
                    restored: boolean;
                } | {
                    /** @constant */
                    kind: "revision";
                    fields: components["schemas"]["ProcessingField"][];
                    reason: string;
                    revision_source: {
                        /** @constant */
                        kind: "operator";
                        actor_id: string;
                    } | {
                        /** @constant */
                        kind: "session";
                        stage: components["schemas"]["ProcessingStageV2"];
                        attempt_id: string;
                    } | {
                        /** @constant */
                        kind: "match";
                    } | {
                        /** @constant */
                        kind: "app";
                    };
                    change_kinds: ("field" | "reading" | "reading_in_brief" | "answer" | "answer_in_brief" | "region" | "count" | "same_item" | "observation" | "evidence" | "proposal" | "match" | "match_hold" | "identity_hold" | "open_question" | "open_flag" | "lot_left" | "identity" | "override" | "value")[];
                };
            })[];
            briefs?: components["schemas"]["SessionHistoryBriefRef"][];
            before?: components["schemas"]["SessionHistoryCursor"];
            bottom_cursor?: components["schemas"]["SessionHistoryCursor"];
            page_full?: boolean;
            stream_cursor: components["schemas"]["LiveCursor"];
        };
        SessionHistoryBrief: {
            attempt_id: string;
            at: string;
            brief: components["schemas"]["SessionBrief"];
        };
        SessionHistoryBriefRef: {
            attempt_id: string;
            at: string;
            stage: components["schemas"]["ProcessingStageV2"];
            sections: {
                name: "batch" | "human" | "asked" | "evidence" | "match" | "observations" | "lots" | "parts" | "identity" | "vocabulary" | "keep_out";
                count: number;
            }[];
            lot_briefs?: {
                job_id: string;
                lot_id: string;
                sections: {
                    name: "batch" | "human" | "asked" | "evidence" | "match" | "observations" | "lots" | "parts" | "identity" | "vocabulary" | "keep_out";
                    count: number;
                }[];
            }[];
        };
        SessionHistoryCursor: string;
        SessionHistoryQuery: {
            before?: components["schemas"]["SessionHistoryCursor"];
            attempt_id?: string;
        };
        RegroupMove: {
            observation_id: string;
            from_lot_id: string | null;
            to_lot_id: string;
            outcome: "applied" | "suggested" | "unchanged";
        };
        LotFormingOutcome: "formed" | "extended" | "suggested" | "unchanged";
        SessionEnvelope: {
            /** @constant */
            schema_version: "bench-intake-session/1";
            job_id: string;
            attempt_id: string;
            command_id: string;
            input_sha256: string;
            /** Format: int64 */
            sequence: string;
            /** @constant */
            kind: "proposal";
            payload: components["schemas"]["StageProposal"];
        } | {
            /** @constant */
            schema_version: "bench-intake-session/1";
            job_id: string;
            attempt_id: string;
            command_id: string;
            input_sha256: string;
            /** Format: int64 */
            sequence: string;
            /** @constant */
            kind: "question";
            payload: components["schemas"]["SessionAskArgsV2"];
        };
        SessionState: "queued" | "running" | "waiting_input" | "finished" | "cancelling" | "cancelled" | "interrupted" | "failed" | "waiting_for_login" | "waiting_for_capacity" | "resume_unavailable";
        SessionStatusArgs: {
            text: string;
        };
        SessionAskArgsV2: {
            /** @constant */
            schema_version: "bench-intake-question/2";
            subject_id: string | null;
            reason: string;
            fields: components["schemas"]["ProcessingField"][];
            title?: string;
            steps: components["schemas"]["QuestionStep"][];
            replaces?: string;
            figures?: {
                source: {
                    /** @constant */
                    kind: "evidence_page";
                    evidence_id: string;
                    version_id: string;
                    page: number;
                };
                view: {
                    region: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    quarter_turns: number;
                    straighten_millidegrees: number;
                };
                marks?: ({
                    kind: "circle" | "ellipse" | "box" | "highlight";
                    geometry: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    label?: string;
                } | {
                    /** @constant */
                    kind: "arrow";
                    geometry: {
                        from: {
                            x: number;
                            y: number;
                        };
                        to: {
                            x: number;
                            y: number;
                        };
                    };
                    label?: string;
                } | {
                    /** @constant */
                    kind: "label";
                    at: {
                        x: number;
                        y: number;
                    };
                    label: string;
                })[];
                caption: string;
                why: string;
            }[];
            /** @constant */
            preview?: true;
        };
        SessionAnswerStepValue: {
            /** @constant */
            kind: "choice";
            option_id: string;
            label: string;
        } | {
            /** @constant */
            kind: "choice";
            other: string;
        } | {
            /** @constant */
            kind: "number";
            value: string;
            basis: "counted" | "estimated";
        } | {
            /** @constant */
            kind: "text";
            text: string;
        };
        SessionAnswerPayload: {
            question_id: string;
            answer_id: string;
            steps: {
                step_id: string;
                value: components["schemas"]["SessionAnswerStepValue"];
            }[];
            identity?: {
                /** Format: int64 */
                asked_under: string;
                /** Format: int64 */
                now: string;
            };
        };
        SessionReplyArgs: {
            inbox_item_id: string;
            text: string;
        };
        SessionReadInboxArgs: {
            /** Format: int64 */
            after_seq: string;
            read_token?: string;
        };
        SessionFetchEvidenceArgs: {
            /** @description Required when more than one active lot in this session can use the requested media. */
            lot_id?: string;
            evidence_id: string;
            version_id?: string;
            page?: number;
            region?: {
                x: number;
                y: number;
                width: number;
                height: number;
                source_width: number;
                source_height: number;
            };
        };
        SessionStageProposeArgs: {
            proposal: components["schemas"]["StagePublishedProposal"];
        };
        SessionUntaggedProposeArgs: {
            proposal: components["schemas"]["ExamineIdentityV2"] | components["schemas"]["ExamineFactsV1"] | components["schemas"]["ResearchIdentityV1"] | {
                /** @constant */
                schema_version: "research/1";
                subject_id: string;
                summary: string;
                relies_on: components["schemas"]["ProcessingReliance"];
                sources: ({
                    /** @constant */
                    kind: "note";
                    note_id: string;
                    text_sha256: string;
                } | {
                    /** @constant */
                    kind: "media_version";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                } | components["schemas"]["WebPageSource"])[];
                category?: {
                    /** @constant */
                    choice: "existing";
                    reference: {
                        observation_id: string;
                        target_context_id: string;
                        /** @constant */
                        model: "category";
                        /** Format: int64 */
                        pk: string;
                    };
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    reason?: string;
                    alternative?: {
                        name: string;
                        reason?: string;
                    };
                } | {
                    /** @constant */
                    choice: "proposed_new";
                    name: string;
                    reason: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                };
                name?: {
                    text: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    alternatives?: {
                        value: string;
                        sources: ({
                            /** @constant */
                            kind: "note";
                            note_id: string;
                            text_sha256: string;
                        } | {
                            /** @constant */
                            kind: "media_version";
                            evidence_id: string;
                            version_id: string;
                            sha256: string;
                        } | components["schemas"]["WebPageSource"])[];
                        /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                        confidence: "high" | "medium" | "low";
                        /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                        source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    }[];
                };
                type?: {
                    text: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    alternatives?: {
                        value: string;
                        sources: ({
                            /** @constant */
                            kind: "note";
                            note_id: string;
                            text_sha256: string;
                        } | {
                            /** @constant */
                            kind: "media_version";
                            evidence_id: string;
                            version_id: string;
                            sha256: string;
                        } | components["schemas"]["WebPageSource"])[];
                        /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                        confidence: "high" | "medium" | "low";
                        /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                        source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    }[];
                };
                manufacturer?: {
                    company: {
                        /** @constant */
                        choice: "existing";
                        reference: {
                            observation_id: string;
                            target_context_id: string;
                            /** @constant */
                            model: "company";
                            /** Format: int64 */
                            pk: string;
                        };
                        sources: ({
                            /** @constant */
                            kind: "note";
                            note_id: string;
                            text_sha256: string;
                        } | {
                            /** @constant */
                            kind: "media_version";
                            evidence_id: string;
                            version_id: string;
                            sha256: string;
                        } | components["schemas"]["WebPageSource"])[];
                        /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                        confidence: "high" | "medium" | "low";
                        /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                        source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                        reason?: string;
                        alternative?: {
                            name: string;
                            reason?: string;
                        };
                    } | {
                        /** @constant */
                        choice: "proposed_new";
                        name: string;
                        reason: string;
                        sources: ({
                            /** @constant */
                            kind: "note";
                            note_id: string;
                            text_sha256: string;
                        } | {
                            /** @constant */
                            kind: "media_version";
                            evidence_id: string;
                            version_id: string;
                            sha256: string;
                        } | components["schemas"]["WebPageSource"])[];
                        /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                        confidence: "high" | "medium" | "low";
                        /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                        source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    };
                    mpn: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    alternatives?: {
                        value: string;
                        sources: ({
                            /** @constant */
                            kind: "note";
                            note_id: string;
                            text_sha256: string;
                        } | {
                            /** @constant */
                            kind: "media_version";
                            evidence_id: string;
                            version_id: string;
                            sha256: string;
                        } | components["schemas"]["WebPageSource"])[];
                        /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                        confidence: "high" | "medium" | "low";
                        /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                        source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    }[];
                };
                description?: {
                    text: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    alternatives?: {
                        value: string;
                        sources: ({
                            /** @constant */
                            kind: "note";
                            note_id: string;
                            text_sha256: string;
                        } | {
                            /** @constant */
                            kind: "media_version";
                            evidence_id: string;
                            version_id: string;
                            sha256: string;
                        } | components["schemas"]["WebPageSource"])[];
                        /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                        confidence: "high" | "medium" | "low";
                        /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                        source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    }[];
                };
                parameters?: {
                    name: string;
                    value: string;
                    template: {
                        observation_id: string;
                        target_context_id: string;
                        /** @constant */
                        model: "parameter_template";
                        /** Format: int64 */
                        pk: string;
                    } | null;
                    category_mapping: {
                        observation_id: string;
                        target_context_id: string;
                        /** @constant */
                        model: "category_parameter";
                        /** Format: int64 */
                        pk: string;
                    } | null;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                    /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                    confidence: "high" | "medium" | "low";
                    /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                    source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    alternatives?: {
                        value: string;
                        sources: ({
                            /** @constant */
                            kind: "note";
                            note_id: string;
                            text_sha256: string;
                        } | {
                            /** @constant */
                            kind: "media_version";
                            evidence_id: string;
                            version_id: string;
                            sha256: string;
                        } | components["schemas"]["WebPageSource"])[];
                        /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
                        confidence: "high" | "medium" | "low";
                        /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
                        source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
                    }[];
                    chosen_because?: string;
                    pages?: number[];
                }[];
                datasheet?: {
                    url?: string;
                    version?: {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    };
                    pages?: number[];
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                };
                notes?: {
                    record: "part" | "stock" | "lot";
                    text: string;
                }[];
                conflicts?: {
                    field: string;
                    values: string[];
                    note?: string;
                    sources: ({
                        /** @constant */
                        kind: "note";
                        note_id: string;
                        text_sha256: string;
                    } | {
                        /** @constant */
                        kind: "media_version";
                        evidence_id: string;
                        version_id: string;
                        sha256: string;
                    } | components["schemas"]["WebPageSource"])[];
                }[];
                config_gaps?: {
                    kind: "category" | "parameter_template" | "company";
                    name: string;
                    reason: string;
                }[];
                match_notes?: components["schemas"]["MatchNote"][];
            };
        };
        SessionInspectRegionArgs: {
            /** @description Required when more than one active lot in this session can use the requested media. */
            lot_id?: string;
            evidence_id: string;
            version_id?: string;
            page?: number;
            region?: {
                x: number;
                y: number;
                width: number;
                height: number;
            };
            preview_width?: number;
            step?: number;
            object?: {
                x: number;
                y: number;
                width: number;
                height: number;
            };
            boxes?: {
                name: string;
                box: {
                    x: number;
                    y: number;
                    width: number;
                    height: number;
                };
            }[];
        };
        SessionMatchLogoArgs: {
            /** @description Required when more than one active lot in this session can use the requested media. */
            lot_id?: string;
            evidence_id: string;
            version_id?: string;
            page?: number;
            view: {
                region: {
                    x: number;
                    y: number;
                    width: number;
                    height: number;
                };
                quarter_turns: number;
                straighten_millidegrees: number;
            };
            top?: number;
        };
        SessionPreviewImagesArgs: {
            /** @description Required when more than one active lot in this session can use the requested media. */
            lot_id?: string;
            crops: {
                label: string;
                recipe: {
                    /** @constant */
                    version: "bench-intake-view/2";
                    source_version_id: string;
                    source_digest: string;
                    page: number;
                    page_width: number;
                    page_height: number;
                    view: {
                        region: {
                            x: number;
                            y: number;
                            width: number;
                            height: number;
                        };
                        quarter_turns: number;
                        straighten_millidegrees: number;
                    };
                    light: {
                        white_balance: boolean;
                        contrast_clip_permille: number | null;
                        gamma_thousandths: number | null;
                        sharpen: boolean;
                    };
                };
            }[];
        };
        SessionProposeImagesArgs: {
            proposal: components["schemas"]["ImagesV1"];
        };
        SessionToolImage: {
            width: number;
            height: number;
            media_type: "image/png" | "image/jpeg";
            sha256: string;
            scale: number;
        };
        SessionStageAskArgs: {
            /** @constant */
            schema_version: "bench-intake-question/2";
            subject_id: string | null;
            reason: string;
            fields: components["schemas"]["ProcessingField"][];
            title?: string;
            steps: components["schemas"]["QuestionStep"][];
            replaces?: string;
            figures?: {
                source: {
                    /** @constant */
                    kind: "evidence_page";
                    evidence_id: string;
                    version_id: string;
                    page: number;
                };
                view: {
                    region: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    quarter_turns: number;
                    straighten_millidegrees: number;
                };
                marks?: ({
                    kind: "circle" | "ellipse" | "box" | "highlight";
                    geometry: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    label?: string;
                } | {
                    /** @constant */
                    kind: "arrow";
                    geometry: {
                        from: {
                            x: number;
                            y: number;
                        };
                        to: {
                            x: number;
                            y: number;
                        };
                    };
                    label?: string;
                } | {
                    /** @constant */
                    kind: "label";
                    at: {
                        x: number;
                        y: number;
                    };
                    label: string;
                })[];
                caption: string;
                why: string;
            }[];
            /** @constant */
            preview?: true;
            new_evidence?: {
                evidence_id: string;
                version_id: string;
            }[];
            conflict?: string;
            blocks_approval?: boolean;
        };
        SessionFlagArgs: {
            kind?: "suggestion" | "problem";
            lot_id?: string;
            fields?: components["schemas"]["ProcessingField"][];
            text?: string;
            withdraw?: string;
        };
        SessionKeepOutputArgs: {
            proposal_id: string;
            patch?: ({
                /** @constant */
                op: "set";
                path: (string | number)[];
                value: unknown;
            } | {
                /** @constant */
                op: "remove";
                path: (string | number)[];
            })[];
            relies_on?: components["schemas"]["ProcessingReliance"];
        };
        SessionCloseQuestionArgs: {
            question_id: string;
            reason: "answered_by_change" | "invalid" | "redundant";
            note?: string;
        };
        LotFlags: {
            batch_id: string;
            flags: {
                id: string;
                lot_id: string;
                kind: "suggestion" | "problem";
                fields: components["schemas"]["ProcessingField"][];
                text: string;
                stage: components["schemas"]["ProcessingStageV2"];
                raised_at: string;
            }[];
        };
        FlagResolution: {
            reason?: string;
        };
        FlagResolutionReceipt: {
            flag_id: string;
            /** @constant */
            state: "resolved";
        };
        SessionRevisionV2: {
            /** @constant */
            schema_version: "bench-intake-revision/2";
            fields: components["schemas"]["ProcessingField"][];
            reason: string;
            changes: components["schemas"]["RevisionChange"][];
            source: {
                /** @constant */
                kind: "operator";
                actor_id: string;
            } | {
                /** @constant */
                kind: "session";
                stage: components["schemas"]["ProcessingStageV2"];
                attempt_id: string;
            } | {
                /** @constant */
                kind: "match";
            } | {
                /** @constant */
                kind: "app";
            };
            /** Format: int64 */
            brief_revision: string;
            /** @constant */
            values_in_brief?: true;
            part?: {
                index: number;
                count: number;
            };
        };
        RevisionChange: {
            /** @constant */
            kind: "field";
            subject_id: string | null;
            field: "markings" | "identity" | "quantity" | "research" | "images" | "part";
            from: string | null;
            to: string | null;
        } | {
            /** @constant */
            kind: "reading";
            observation_id: string;
            reading_from: components["schemas"]["EvidenceReadings"] | null;
            reading_to: components["schemas"]["EvidenceReadings"];
        } | {
            /** @constant */
            kind: "reading_in_brief";
            observation_id: string;
            /** Format: int64 */
            revision: string;
        } | {
            /** @constant */
            kind: "answer";
            question_id: string;
            answer_id: string;
            steps: {
                step_id: string;
                value: components["schemas"]["SessionAnswerStepValue"];
            }[];
        } | {
            /** @constant */
            kind: "answer_in_brief";
            question_id: string;
            answer_id: string;
        } | {
            /** @constant */
            kind: "region";
            observation_id: string;
            region_from: components["schemas"]["EvidenceRegion"];
            region_to: components["schemas"]["EvidenceRegion"];
        } | {
            /** @constant */
            kind: "count";
            observation_id: string;
            count_from: number | null;
            count_to: number | null;
        } | {
            /** @constant */
            kind: "same_item";
            observation_id: string;
            same_as_from: string | null;
            same_as_to: string | null;
        } | {
            /** @constant */
            kind: "observation";
            observation_id: string;
            lot_from: string | null;
            lot_to: string | null;
        } | {
            /** @constant */
            kind: "evidence";
            evidence_id: string;
            /** @constant */
            removed: true;
        } | {
            /** @constant */
            kind: "proposal";
            proposal_id: string;
            proposal_kind: string;
            state: "published" | "stale";
            reason?: "source_superseded" | "evidence_removed" | "answer_received" | "operator_correction" | "lot_regrouped" | "subject_retired";
        } | {
            /** @constant */
            kind: "match";
            lot_id: string;
            from: string | null;
            to: string | null;
            /** Format: int64 */
            generation?: string;
            /** Format: int64 */
            identity_revision?: string;
            mode?: components["schemas"]["StageMode"];
        } | {
            /** @constant */
            kind: "match_hold";
            lot_id: string;
        } | {
            /** @constant */
            kind: "identity_hold";
            lot_id: string;
        } | {
            /** @constant */
            kind: "open_question";
            lot_id: string;
            question_id: string;
            /** Format: int64 */
            identity_revision?: string;
        } | {
            /** @constant */
            kind: "open_flag";
            lot_id: string;
            flag_id: string;
        } | {
            /** @constant */
            kind: "lot_left";
            lot_id: string;
            why: "released" | "finished" | "cancelled";
        } | {
            /** @constant */
            kind: "identity";
            lot_id: string;
            /** Format: int64 */
            from: string;
            /** Format: int64 */
            to: string;
            fields: ("mpn" | "manufacturer" | "aliases" | "cross_references" | "resolution" | "match_notes")[];
        } | {
            /** @constant */
            kind: "override";
            lot_id: string;
            field: "mpn" | "manufacturer" | "quantity" | "packaging" | "date_code" | "condition";
            proposal_id: string;
            agent_value: string | null;
            operator_value: string | null;
            via: "edit" | "answer" | "match";
            pair: string;
        } | {
            /** @constant */
            kind: "value";
            lot_id: string;
            field: "quantity" | "packaging" | "date_code" | "condition";
            to: string | null;
            ref: string;
        };
        SessionToolError: "capability_refused" | "tool_not_allowed" | "validation_failed" | "status_rate_limited" | "source_not_delivered" | "stale" | "inbox_item_unknown" | "session_not_running" | "capacity_reached" | "tool_failed" | "media_evidence_removed" | "preview_not_ready" | "preview_busy" | "outcome_uncertain" | "brief_revision_unavailable" | "tool_unavailable" | "web_source_unavailable";
        SessionToolResult: {
            /** @constant */
            ok: true;
            pending_inbox: number;
            /** Format: int64 */
            revision?: string;
            source?: {
                /** @constant */
                kind: "media_version";
                evidence_id: string;
                version_id: string;
                sha256: string;
            };
            id?: string;
            /** @constant */
            unchanged?: true;
            kept_from?: string;
            closure?: {
                reason: "answered_by_change" | "invalid" | "redundant";
                note: string | null;
                closed_at: string;
            };
            items?: components["schemas"]["SessionInboxItem"][];
            read_token?: string;
            pages?: {
                page: number;
                width: number;
                height: number;
            }[];
            delivered?: {
                page: number;
                width: number;
                height: number;
                scale: number;
                region?: {
                    x: number;
                    y: number;
                    width: number;
                    height: number;
                };
                media_type: "image/png" | "image/jpeg";
                sha256: string;
            };
            preview?: {
                figure: number;
                width: number;
                height: number;
                media_type: "image/png" | "image/jpeg";
                sha256: string;
            }[];
            evidence_label?: string;
            evidence_note?: string;
            suggested?: boolean;
            part_subject_id?: string;
            brief?: components["schemas"]["SessionBriefPage"];
            /** Format: int64 */
            view_seq?: string;
            existing_question?: {
                question: {
                    /** @constant */
                    kind: "question";
                    question_id: string;
                    job_id: string;
                    subject_id: string | null;
                    fields: components["schemas"]["ProcessingField"][];
                    state: "open" | "answered" | "superseded";
                    title: string;
                    steps: {
                        id: string;
                        prompt: string;
                        assumption: string;
                    }[];
                    answer_id: string | null;
                };
                answer: {
                    /** @constant */
                    kind: "answer";
                    /** @constant */
                    source: "human";
                    question_id: string;
                    answer_id: string;
                    subject_id: string | null;
                    actor_id: string;
                    answered_at: string;
                    steps: {
                        step_id: string;
                        prompt: string;
                        value: string;
                    }[];
                } | null;
            };
            sections?: {
                section: string;
                title: string;
            }[];
            section?: {
                section: string;
                title: string;
                text: string;
            };
            images?: components["schemas"]["SessionToolImage"][];
            grid?: {
                region: {
                    x: number;
                    y: number;
                    width: number;
                    height: number;
                };
                scale: number;
                step: number;
                x_labels: number[];
                y_labels: number[];
                boxes: {
                    name: string;
                    drawn_label: string | null;
                    box: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    aspect: number;
                    margins: {
                        left: number;
                        right: number;
                        top: number;
                        bottom: number;
                    } | null;
                    clips: boolean;
                    off_centre: ("x" | "y")[];
                }[];
            };
            crops?: ({
                /** @constant */
                state: "rendered";
                label: string;
                width: number;
                height: number;
                flags: ("corner_guard" | "white_balance_held_back")[];
                white_balance_gains: {
                    red: number;
                    green: number;
                    blue: number;
                } | null;
            } | {
                /** @constant */
                state: "refused";
                label: string;
                /** @constant */
                reason: "white_balance_hue_guard";
            })[];
            candidates?: {
                id: string;
                manufacturer: string;
                family: string;
                page: string;
                score: number;
            }[];
            open_flags?: {
                id: string;
                kind: "suggestion" | "problem";
                lot_id: string;
                fields: components["schemas"]["ProcessingField"][];
                text: string;
            }[];
            flag?: {
                id: string;
                kind: "suggestion" | "problem";
                lot_id: string;
                fields: components["schemas"]["ProcessingField"][];
                text: string;
                state: "open" | "withdrawn" | "resolved";
                created: boolean;
            };
            vocabulary?: {
                entries: {
                    /** @constant */
                    kind: "vocabulary";
                    reference: {
                        observation_id: string;
                        target_context_id: string;
                        model: "category" | "parameter_template" | "category_parameter" | "company";
                        /** Format: int64 */
                        pk: string;
                    };
                    label: string;
                    mapping?: components["schemas"]["InventoryMapping"];
                    path?: string;
                }[];
                total: number;
                next_page_token?: string;
            };
            inventree?: components["schemas"]["CatalogueLookup"];
            tags?: components["schemas"]["TagLookup"];
        } | {
            /** @constant */
            ok: false;
            error: components["schemas"]["SessionToolError"];
            issues?: {
                path: string;
                rule: string;
                reason: string;
            }[];
            message: string;
            pending_inbox: number;
            /** Format: int64 */
            revision?: string;
            conflicts?: components["schemas"]["LotFormingConflict"][];
        };
        SessionOutboxItem: {
            session_id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            /** @constant */
            kind: "status";
            payload: components["schemas"]["SessionStatusArgs"];
        } | {
            session_id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            /** @constant */
            kind: "observation";
            payload: {
                evidence_observation_id: string;
            };
        } | {
            session_id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            /** @constant */
            kind: "lot";
            payload: {
                lot_id: string;
                outcome?: components["schemas"]["LotFormingOutcome"];
                separation_reason?: string;
            };
        } | {
            session_id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            /** @constant */
            kind: "regroup";
            payload: {
                lot_ids: string[];
                moves?: components["schemas"]["RegroupMove"][];
            };
        } | {
            session_id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            /** @constant */
            kind: "proposal";
            payload: {
                proposal_id: string;
            };
        } | {
            session_id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            /** @constant */
            kind: "question";
            payload: {
                question_id: string;
            };
        } | {
            session_id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            /** @constant */
            kind: "reply";
            payload: components["schemas"]["SessionReplyArgs"];
        } | {
            session_id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            /** @constant */
            kind: "photo_view";
            payload: components["schemas"]["SessionPhotoView"];
        } | {
            session_id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            /** @constant */
            kind: "photo_release";
            payload: {
                /** Format: int64 */
                view_seq: string;
            };
        };
        SessionPhotoView: {
            evidence_id: string;
            version_id: string;
            page: number;
            region?: {
                x: number;
                y: number;
                width: number;
                height: number;
            };
            delivered: {
                width: number;
                height: number;
                media_type: "image/png" | "image/jpeg";
                sha256: string;
            };
        };
        SessionInboxItem: {
            id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            lot_id?: string;
            /** @constant */
            kind: "answer";
            payload: components["schemas"]["SessionAnswerPayload"];
        } | {
            id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            lot_id?: string;
            /** @constant */
            kind: "chat";
            payload: {
                text: string;
            };
        } | {
            id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            lot_id?: string;
            /** @constant */
            kind: "evidence";
            payload: {
                evidence_id: string;
                version_id: string;
            };
        } | {
            id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            lot_id?: string;
            /** @constant */
            kind: "instruction";
            payload: {
                instruction_id: string;
                text: string;
                group_id: string | null;
            };
        } | {
            id: string;
            /** Format: int64 */
            seq: string;
            created_at: string;
            lot_id?: string;
            /** @constant */
            kind: "revision";
            payload: components["schemas"]["SessionRevisionV2"];
        };
        SessionInboxSubmission: {
            idempotency_key: string;
            text: string;
            attempt_id?: string;
        };
        SessionInboxReceipt: {
            item_id: string;
            /** Format: int64 */
            seq: string;
        };
        SessionInboxQuery: {
            /** @constant */
            receipt_only?: "true";
            record_key?: string;
            /** Format: int64 */
            capture_revision?: string;
        };
        SessionFailure: {
            id: string;
            category: "authentication" | "configuration" | "tool_policy" | "validation" | "evidence" | "provider_network" | "timeout" | "interrupted" | "resources" | "internal";
            summary: string;
            recovery: string;
            details_available: boolean;
            attempt_id: string;
            lineage_id: string;
            /** Format: int64 */
            turn: string;
            timestamp: string;
            correlation_id: string;
            code: string;
            stage: "startup" | "turn" | "reap";
            provider: "codex" | "claude" | null;
            model: string | null;
            cli_version: string | null;
            provider_session_id: string | null;
            causes: {
                code: string;
                summary: string;
            }[];
            truncated: boolean;
            provider_error?: {
                kind: "unknown" | "authentication_failed" | "oauth_org_not_allowed" | "account_on_hold" | "verification_required" | "billing_error" | "rate_limit" | "overloaded" | "invalid_request" | "model_not_found" | "server_error" | "max_output_tokens" | "cloud_credential_error" | "contextWindowExceeded" | "sessionBudgetExceeded" | "usageLimitExceeded" | "rateLimitExceeded" | "flexUnavailable" | "serverOverloaded" | "modelNotFound" | "policyCapacityUnavailable" | "cyberPolicy" | "misalignmentPolicyViolation" | "tooManyDenials" | "internalServerError" | "unauthorized" | "badRequest" | "threadRollbackFailed" | "sandboxError" | "other" | "httpConnectionFailed" | "responseStreamConnectionFailed" | "responseStreamDisconnected" | "responseTooManyFailedAttempts" | "activeTurnNotSteerable";
                result: ("success" | "error_during_execution" | "error_max_turns") | null;
                http_status: number | null;
            };
            refused_tool?: {
                event: "item" | "request";
                type: "unknown" | "userMessage" | "hookPrompt" | "agentMessage" | "functionCallOutput" | "plan" | "reasoning" | "commandExecution" | "fileChange" | "mcpToolCall" | "dynamicToolCall" | "collabAgentToolCall" | "subAgentActivity" | "webSearch" | "imageView" | "sleep" | "imageGeneration" | "enteredReviewMode" | "exitedReviewMode" | "contextCompaction" | "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" | "item/tool/requestUserInput" | "mcpServer/elicitation/request" | "item/permissions/requestApproval" | "item/tool/call" | "account/chatgptAuthTokens/refresh" | "attestation/generate" | "applyPatchApproval" | "execCommandApproval";
                server: ("unknown" | "intake" | "codex") | null;
                tool: ("unknown" | "list_mcp_resources" | "list_mcp_resource_templates" | "read_mcp_resource") | null;
            };
        };
        SessionFailureSummary: {
            id: string;
            category: "authentication" | "configuration" | "tool_policy" | "validation" | "evidence" | "provider_network" | "timeout" | "interrupted" | "resources" | "internal";
            summary: string;
            recovery: string;
            details_available: boolean;
            failed_at: string;
            cause?: components["schemas"]["SessionFailureCause"];
            last_status?: {
                text: string;
                at: string;
            };
        };
        SessionFailureCause: {
            code: "agent_login_required" | "agent_credentials_unavailable" | "agent_process_unavailable" | "agent_vm_unavailable" | "agent_version_unqualified" | "agent_version_unavailable" | "agent_admission_unavailable" | "agent_admission_timeout" | "agent_home_unavailable" | "agent_home_customizations_refused" | "agent_input_invalid" | "agent_profile_retired" | "agent_host_customization_refused" | "agent_policy_refused" | "agent_tool_refused" | "agent_request_refused" | "agent_protocol_invalid" | "agent_process_failed" | "agent_input_closed" | "agent_delivery_failed" | "agent_turn_failed" | "agent_result_missing" | "agent_truncated_frame" | "agent_output_capacity" | "agent_frame_capacity" | "agent_memory_exhausted" | "agent_timeout" | "agent_cancelled" | "agent_worker_interrupted" | "resume_unavailable" | "agent_reap_pending" | "invalid_contract" | "evidence_unavailable" | "agent_unknown";
            provider: "codex" | "claude" | null;
            provider_error?: {
                kind: "unknown" | "authentication_failed" | "oauth_org_not_allowed" | "account_on_hold" | "verification_required" | "billing_error" | "rate_limit" | "overloaded" | "invalid_request" | "model_not_found" | "server_error" | "max_output_tokens" | "cloud_credential_error" | "contextWindowExceeded" | "sessionBudgetExceeded" | "usageLimitExceeded" | "rateLimitExceeded" | "flexUnavailable" | "serverOverloaded" | "modelNotFound" | "policyCapacityUnavailable" | "cyberPolicy" | "misalignmentPolicyViolation" | "tooManyDenials" | "internalServerError" | "unauthorized" | "badRequest" | "threadRollbackFailed" | "sandboxError" | "other" | "httpConnectionFailed" | "responseStreamConnectionFailed" | "responseStreamDisconnected" | "responseTooManyFailedAttempts" | "activeTurnNotSteerable";
                result: ("success" | "error_during_execution" | "error_max_turns") | null;
                http_status: number | null;
            };
        };
        RawOutputMeta: {
            stdout: {
                bytes_read: number;
                bytes_kept: number;
                bytes_omitted: number;
                bytes_refused: number;
                lines_read: number;
                lines_omitted: number;
            };
            stderr: {
                bytes_read: number;
                bytes_kept: number;
                bytes_omitted: number;
                bytes_refused: number;
            };
            redactions: number;
            incomplete: boolean;
            /** @constant */
            withheld?: "credentials_unestablished";
        };
        RawOutputTurnSummary: {
            /** Format: int64 */
            turn: string;
            /** @constant */
            available: false;
        } | {
            /** Format: int64 */
            turn: string;
            /** @constant */
            available: true;
            provider: "claude" | "codex";
            settled_state: components["schemas"]["SessionState"];
            captured_at: string;
            meta: components["schemas"]["RawOutputMeta"];
        };
        RawOutputTurnList: {
            /** Format: int64 */
            turn_count: string;
            turns: components["schemas"]["RawOutputTurnSummary"][];
            /** Format: int64 */
            failure_turn?: string;
        };
        RawOutputTurn: {
            /** Format: int64 */
            turn: string;
            /** @constant */
            available: false;
        } | {
            /** Format: int64 */
            turn: string;
            /** @constant */
            available: true;
            provider: "claude" | "codex";
            settled_state: components["schemas"]["SessionState"];
            captured_at: string;
            meta: components["schemas"]["RawOutputMeta"];
            stdout: string;
            stderr: string;
        };
        EvidenceRegion: {
            /** @constant */
            kind: "pixels";
            x: number;
            y: number;
            width: number;
            height: number;
            source_width: number;
            source_height: number;
        } | {
            /** @constant */
            kind: "lines";
            from_line: number;
            to_line: number;
        };
        EvidenceReadings: {
            markings: string[];
            text?: string;
            /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
            source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
            /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
            confidence?: "high" | "medium" | "low";
        };
        AgentEvidenceReadings: {
            markings: string[];
            text?: string;
            /** @description Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it. */
            source_kind?: "label" | "packing_slip" | "handwriting" | "distributor_page" | "manufacturer_page" | "datasheet";
            /** @description high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer. */
            confidence: "high" | "medium" | "low";
        };
        CaptureEvidenceObservation: {
            id: string;
            evidence_version_id: string;
            page: number;
            region: components["schemas"]["EvidenceRegion"];
            readings: components["schemas"]["EvidenceReadings"];
            visible_count: number | null;
            status: "active" | "suggested";
            supersedes_observation_id: string | null;
            origin: "agent" | "operator";
            agent_session_id: string | null;
            operator_edited: boolean;
            /** Format: int64 */
            revision: string;
            lot_id: string | null;
            suggested_lot_ids: string[];
            same_item_as?: string;
        };
        RecordObservationArgs: {
            /** Format: int64 */
            base_revision: string;
            observation_id?: string;
            evidence_version_id: string;
            page?: number;
            region: components["schemas"]["EvidenceRegion"];
            readings: components["schemas"]["AgentEvidenceReadings"];
            visible_count?: number;
        };
        ProposeLotArgs: {
            /** Format: int64 */
            base_revision: string;
            lot_id?: string;
            label?: string;
            observation_ids: string[];
            part?: {
                part_subject_id: string;
            } | {
                label: string;
            };
            separation_reason?: string;
        };
        RegroupArgs: {
            /** Format: int64 */
            base_revision: string;
            moves: {
                observation_id: string;
                to_lot_id: string;
            }[];
        };
        LotFormingConflict: {
            kind: "observation" | "lot";
            id: string;
            reason: "changed" | "operator_edited" | "retired" | "missing";
            revision: string | null;
            lot_id?: string | null;
            operator_edited?: boolean;
        };
        SessionBrief: {
            /** @constant */
            schema_version: "bench-intake-brief/1";
            stage: components["schemas"]["ProcessingStageV2"];
            lot_id: string | null;
            /** Format: int64 */
            revision: string;
            sections: {
                name: "batch" | "human" | "asked" | "evidence" | "match" | "observations" | "lots" | "parts" | "identity" | "vocabulary" | "keep_out";
                count: number;
            }[];
            entries: ({
                /** @constant */
                kind: "batch";
                batch_id: string;
                title: string;
                defaults: components["schemas"]["CaptureDefaults"];
                web: {
                    public_pages: boolean;
                    prefer_datasheets: boolean;
                };
            } | {
                /** @constant */
                kind: "instruction";
                instruction_id: string;
                group_id: string | null;
                text: string;
            } | {
                /** @constant */
                kind: "note";
                /** @constant */
                source: "human";
                note_id: string;
                subject_id: string | null;
                evidence_id: string | null;
                group_id: string | null;
                text: string;
                text_sha256: string;
                actor_id: string;
                created_at: string;
            } | {
                /** @constant */
                kind: "setting_note";
                /** @constant */
                source: "human";
                scope: "batch" | "order";
                /** Format: int64 */
                version: string;
                text: string;
                text_sha256: string;
                actor_id: string;
                created_at: string;
            } | {
                /** @constant */
                kind: "step_guidance";
                /** @constant */
                source: "human";
                stage: components["schemas"]["ProcessingStageV2"];
                text: string;
            } | {
                /** @constant */
                kind: "answer";
                /** @constant */
                source: "human";
                question_id: string;
                answer_id: string;
                subject_id: string | null;
                actor_id: string;
                answered_at: string;
                steps: {
                    step_id: string;
                    prompt: string;
                    value: string;
                }[];
            } | {
                /** @constant */
                kind: "correction";
                source: "human" | "agent";
                observation_id: string;
                lot_id: string | null;
                before: components["schemas"]["EvidenceReadings"] | null;
                after: components["schemas"]["EvidenceReadings"];
                earlier_known: boolean;
                actor_id: string | null;
                corrected_at: string | null;
                revision: string | null;
            } | {
                /** @constant */
                kind: "lot_edit";
                /** @constant */
                source: "human";
                edit_id: string;
                lot_id: string;
                /** Format: int64 */
                lot_revision: string;
                label: string;
                quantity: components["schemas"]["CaptureQuantity"];
                part_subject_id: string | null;
                excluded: {
                    reason: string;
                    at: string;
                } | null;
            } | {
                /** @constant */
                kind: "question";
                question_id: string;
                job_id: string;
                subject_id: string | null;
                fields: components["schemas"]["ProcessingField"][];
                state: "open" | "answered" | "superseded";
                title: string;
                steps: {
                    id: string;
                    prompt: string;
                    assumption: string;
                }[];
                answer_id: string | null;
            } | {
                /** @constant */
                kind: "evidence";
                evidence_id: string;
                version_id: string;
                sha256: string;
                media_type: string;
                label: string | null;
                regions: {
                    observation_id: string;
                    page: number;
                    region: components["schemas"]["EvidenceRegion"];
                    lot_id: string | null;
                }[];
            } | {
                /** @constant */
                kind: "observation";
                observation: components["schemas"]["CaptureEvidenceObservation"];
            } | {
                /** @constant */
                kind: "lot";
                lot_id: string;
                label: string;
                origin: "agent" | "operator";
                operator_edited: boolean;
                retired: boolean;
                excluded: {
                    reason: string;
                    at: string;
                } | null;
                reexamine: boolean;
                reexamine_reasons: {
                    reason: "observation_edited" | "same_item_changed";
                    observation_id: string;
                    /** Format: int64 */
                    revision: string;
                }[];
                reexamine_reasons_omitted: number;
                part_subject_id: string | null;
                estimated_quantity: string | null;
                quantity_basis: string | null;
                observation_set_version: string | null;
                observation_ids: string[];
                suggested_observation_ids: string[];
            } | {
                /** @constant */
                kind: "part";
                part_subject_id: string;
                label: string;
                /** Format: int64 */
                revision: string;
            } | {
                /** @constant */
                kind: "identity";
                proposal_id: string;
                stale: boolean;
                proposal: components["schemas"]["ExamineIdentityV2"] | components["schemas"]["ResearchIdentityV1"];
            } | {
                /** @constant */
                kind: "facts";
                proposal_id: string;
                stale: boolean;
                proposal: components["schemas"]["ExamineFactsV1"];
            } | {
                /** @constant */
                kind: "values";
                lot_id: string;
                values: [
                    {
                        /** @constant */
                        field: "quantity";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "quantity";
                        value: string | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "quantity";
                        value: string;
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "quantity";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    },
                    {
                        /** @constant */
                        field: "packaging";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "packaging";
                        value: components["schemas"]["StockPackaging"] | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "packaging";
                        value: {
                            kind: string;
                            seal?: "sealed" | "unsealed" | "resealed" | "opened" | "partially opened" | "damaged" | "unknown";
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "packaging";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    },
                    {
                        /** @constant */
                        field: "date_code";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "date_code";
                        value: string | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "date_code";
                        value: string;
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "date_code";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    },
                    {
                        /** @constant */
                        field: "condition";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "condition";
                        value: ("ok" | "unopened" | "attention" | "damaged" | "quarantined") | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "condition";
                        value: string;
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "condition";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    }
                ];
            } | {
                /** @constant */
                kind: "vocabulary";
                reference: {
                    observation_id: string;
                    target_context_id: string;
                    model: "category" | "parameter_template" | "category_parameter" | "company";
                    /** Format: int64 */
                    pk: string;
                };
                label: string;
                mapping?: components["schemas"]["InventoryMapping"];
                path?: string;
            } | {
                /** @constant */
                kind: "keep_out";
                observation_id: string;
                lot_id: string | null;
                evidence_version_id: string;
                page: number;
                region: components["schemas"]["EvidenceRegion"];
                markings: string[];
            } | {
                /** @constant */
                kind: "match";
                match: components["schemas"]["MatchLot"];
            } | {
                /** @constant */
                kind: "dropped_amendment";
                /** @constant */
                use: "context_only";
                lot_id: string;
                proposal_id: string;
                stale_reason: "source_superseded" | "evidence_removed" | "answer_received" | "operator_correction" | "lot_regrouped" | "subject_retired";
                fields: ("mpn" | "manufacturer" | "aliases" | "cross_references" | "resolution" | "match_notes")[];
                proposal: components["schemas"]["ResearchIdentityV1"] | null;
                withheld: "evidence_deleted" | "evidence_unchecked" | null;
            })[];
        };
        SealedBrief: {
            /** @constant */
            schema_version: "bench-intake-brief/1";
            stage: components["schemas"]["ProcessingStageV2"];
            lot_id: string | null;
            /** Format: int64 */
            revision: string;
            sections: {
                name: "batch" | "human" | "asked" | "evidence" | "match" | "observations" | "lots" | "parts" | "identity" | "vocabulary" | "keep_out";
                count: number;
            }[];
            sha256: string;
            pages: {
                index: number;
                sha256: string;
                entry_count: number;
                entries?: ({
                    /** @constant */
                    kind: "batch";
                    batch_id: string;
                    title: string;
                    defaults: components["schemas"]["CaptureDefaults"];
                    web: {
                        public_pages: boolean;
                        prefer_datasheets: boolean;
                    };
                } | {
                    /** @constant */
                    kind: "instruction";
                    instruction_id: string;
                    group_id: string | null;
                    text: string;
                } | {
                    /** @constant */
                    kind: "note";
                    /** @constant */
                    source: "human";
                    note_id: string;
                    subject_id: string | null;
                    evidence_id: string | null;
                    group_id: string | null;
                    text: string;
                    text_sha256: string;
                    actor_id: string;
                    created_at: string;
                } | {
                    /** @constant */
                    kind: "setting_note";
                    /** @constant */
                    source: "human";
                    scope: "batch" | "order";
                    /** Format: int64 */
                    version: string;
                    text: string;
                    text_sha256: string;
                    actor_id: string;
                    created_at: string;
                } | {
                    /** @constant */
                    kind: "step_guidance";
                    /** @constant */
                    source: "human";
                    stage: components["schemas"]["ProcessingStageV2"];
                    text: string;
                } | {
                    /** @constant */
                    kind: "answer";
                    /** @constant */
                    source: "human";
                    question_id: string;
                    answer_id: string;
                    subject_id: string | null;
                    actor_id: string;
                    answered_at: string;
                    steps: {
                        step_id: string;
                        prompt: string;
                        value: string;
                    }[];
                } | {
                    /** @constant */
                    kind: "correction";
                    source: "human" | "agent";
                    observation_id: string;
                    lot_id: string | null;
                    before: components["schemas"]["EvidenceReadings"] | null;
                    after: components["schemas"]["EvidenceReadings"];
                    earlier_known: boolean;
                    actor_id: string | null;
                    corrected_at: string | null;
                    revision: string | null;
                } | {
                    /** @constant */
                    kind: "lot_edit";
                    /** @constant */
                    source: "human";
                    edit_id: string;
                    lot_id: string;
                    /** Format: int64 */
                    lot_revision: string;
                    label: string;
                    quantity: components["schemas"]["CaptureQuantity"];
                    part_subject_id: string | null;
                    excluded: {
                        reason: string;
                        at: string;
                    } | null;
                } | {
                    /** @constant */
                    kind: "question";
                    question_id: string;
                    job_id: string;
                    subject_id: string | null;
                    fields: components["schemas"]["ProcessingField"][];
                    state: "open" | "answered" | "superseded";
                    title: string;
                    steps: {
                        id: string;
                        prompt: string;
                        assumption: string;
                    }[];
                    answer_id: string | null;
                } | {
                    /** @constant */
                    kind: "evidence";
                    evidence_id: string;
                    version_id: string;
                    sha256: string;
                    media_type: string;
                    label: string | null;
                    regions: {
                        observation_id: string;
                        page: number;
                        region: components["schemas"]["EvidenceRegion"];
                        lot_id: string | null;
                    }[];
                } | {
                    /** @constant */
                    kind: "observation";
                    observation: components["schemas"]["CaptureEvidenceObservation"];
                } | {
                    /** @constant */
                    kind: "lot";
                    lot_id: string;
                    label: string;
                    origin: "agent" | "operator";
                    operator_edited: boolean;
                    retired: boolean;
                    excluded: {
                        reason: string;
                        at: string;
                    } | null;
                    reexamine: boolean;
                    reexamine_reasons: {
                        reason: "observation_edited" | "same_item_changed";
                        observation_id: string;
                        /** Format: int64 */
                        revision: string;
                    }[];
                    reexamine_reasons_omitted: number;
                    part_subject_id: string | null;
                    estimated_quantity: string | null;
                    quantity_basis: string | null;
                    observation_set_version: string | null;
                    observation_ids: string[];
                    suggested_observation_ids: string[];
                } | {
                    /** @constant */
                    kind: "part";
                    part_subject_id: string;
                    label: string;
                    /** Format: int64 */
                    revision: string;
                } | {
                    /** @constant */
                    kind: "identity";
                    proposal_id: string;
                    stale: boolean;
                    proposal: components["schemas"]["ExamineIdentityV2"] | components["schemas"]["ResearchIdentityV1"];
                } | {
                    /** @constant */
                    kind: "facts";
                    proposal_id: string;
                    stale: boolean;
                    proposal: components["schemas"]["ExamineFactsV1"];
                } | {
                    /** @constant */
                    kind: "values";
                    lot_id: string;
                    values: [
                        {
                            /** @constant */
                            field: "quantity";
                            value: null;
                            from: null;
                            /** @constant */
                            used: "blank";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "quantity";
                            value: string | {
                                /** @constant */
                                cleared: true;
                            } | {
                                /** @constant */
                                unknown: true;
                            };
                            from: {
                                /** @constant */
                                kind: "operator";
                            };
                            /** @constant */
                            used: "accepted";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "quantity";
                            value: string;
                            from: {
                                /** @constant */
                                kind: "agent";
                                /** @constant */
                                stage: "examine";
                                proposal_id: string;
                            };
                            used: "accepted" | "provisional" | "held" | "blank";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "quantity";
                            value: {
                                /** @constant */
                                unknown: true;
                            };
                            from: {
                                /** @constant */
                                kind: "agent";
                                /** @constant */
                                stage: "examine";
                                proposal_id: string;
                            };
                            used: "held" | "blank";
                            ref: string;
                        },
                        {
                            /** @constant */
                            field: "packaging";
                            value: null;
                            from: null;
                            /** @constant */
                            used: "blank";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "packaging";
                            value: components["schemas"]["StockPackaging"] | {
                                /** @constant */
                                cleared: true;
                            } | {
                                /** @constant */
                                unknown: true;
                            };
                            from: {
                                /** @constant */
                                kind: "operator";
                            };
                            /** @constant */
                            used: "accepted";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "packaging";
                            value: {
                                kind: string;
                                seal?: "sealed" | "unsealed" | "resealed" | "opened" | "partially opened" | "damaged" | "unknown";
                            };
                            from: {
                                /** @constant */
                                kind: "agent";
                                /** @constant */
                                stage: "examine";
                                proposal_id: string;
                            };
                            used: "accepted" | "provisional" | "held" | "blank";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "packaging";
                            value: {
                                /** @constant */
                                unknown: true;
                            };
                            from: {
                                /** @constant */
                                kind: "agent";
                                /** @constant */
                                stage: "examine";
                                proposal_id: string;
                            };
                            used: "held" | "blank";
                            ref: string;
                        },
                        {
                            /** @constant */
                            field: "date_code";
                            value: null;
                            from: null;
                            /** @constant */
                            used: "blank";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "date_code";
                            value: string | {
                                /** @constant */
                                cleared: true;
                            } | {
                                /** @constant */
                                unknown: true;
                            };
                            from: {
                                /** @constant */
                                kind: "operator";
                            };
                            /** @constant */
                            used: "accepted";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "date_code";
                            value: string;
                            from: {
                                /** @constant */
                                kind: "agent";
                                /** @constant */
                                stage: "examine";
                                proposal_id: string;
                            };
                            used: "accepted" | "provisional" | "held" | "blank";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "date_code";
                            value: {
                                /** @constant */
                                unknown: true;
                            };
                            from: {
                                /** @constant */
                                kind: "agent";
                                /** @constant */
                                stage: "examine";
                                proposal_id: string;
                            };
                            used: "held" | "blank";
                            ref: string;
                        },
                        {
                            /** @constant */
                            field: "condition";
                            value: null;
                            from: null;
                            /** @constant */
                            used: "blank";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "condition";
                            value: ("ok" | "unopened" | "attention" | "damaged" | "quarantined") | {
                                /** @constant */
                                cleared: true;
                            } | {
                                /** @constant */
                                unknown: true;
                            };
                            from: {
                                /** @constant */
                                kind: "operator";
                            };
                            /** @constant */
                            used: "accepted";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "condition";
                            value: string;
                            from: {
                                /** @constant */
                                kind: "agent";
                                /** @constant */
                                stage: "examine";
                                proposal_id: string;
                            };
                            used: "accepted" | "provisional" | "held" | "blank";
                            ref: string;
                        } | {
                            /** @constant */
                            field: "condition";
                            value: {
                                /** @constant */
                                unknown: true;
                            };
                            from: {
                                /** @constant */
                                kind: "agent";
                                /** @constant */
                                stage: "examine";
                                proposal_id: string;
                            };
                            used: "held" | "blank";
                            ref: string;
                        }
                    ];
                } | {
                    /** @constant */
                    kind: "vocabulary";
                    reference: {
                        observation_id: string;
                        target_context_id: string;
                        model: "category" | "parameter_template" | "category_parameter" | "company";
                        /** Format: int64 */
                        pk: string;
                    };
                    label: string;
                    mapping?: components["schemas"]["InventoryMapping"];
                    path?: string;
                } | {
                    /** @constant */
                    kind: "keep_out";
                    observation_id: string;
                    lot_id: string | null;
                    evidence_version_id: string;
                    page: number;
                    region: components["schemas"]["EvidenceRegion"];
                    markings: string[];
                } | {
                    /** @constant */
                    kind: "match";
                    match: components["schemas"]["MatchLot"];
                } | {
                    /** @constant */
                    kind: "dropped_amendment";
                    /** @constant */
                    use: "context_only";
                    lot_id: string;
                    proposal_id: string;
                    stale_reason: "source_superseded" | "evidence_removed" | "answer_received" | "operator_correction" | "lot_regrouped" | "subject_retired";
                    fields: ("mpn" | "manufacturer" | "aliases" | "cross_references" | "resolution" | "match_notes")[];
                    proposal: components["schemas"]["ResearchIdentityV1"] | null;
                    withheld: "evidence_deleted" | "evidence_unchecked" | null;
                })[];
            }[];
        };
        BriefPage: {
            /** @constant */
            schema_version: "bench-intake-brief-page/1";
            index: number;
            entries: ({
                /** @constant */
                kind: "batch";
                batch_id: string;
                title: string;
                defaults: components["schemas"]["CaptureDefaults"];
                web: {
                    public_pages: boolean;
                    prefer_datasheets: boolean;
                };
            } | {
                /** @constant */
                kind: "instruction";
                instruction_id: string;
                group_id: string | null;
                text: string;
            } | {
                /** @constant */
                kind: "note";
                /** @constant */
                source: "human";
                note_id: string;
                subject_id: string | null;
                evidence_id: string | null;
                group_id: string | null;
                text: string;
                text_sha256: string;
                actor_id: string;
                created_at: string;
            } | {
                /** @constant */
                kind: "setting_note";
                /** @constant */
                source: "human";
                scope: "batch" | "order";
                /** Format: int64 */
                version: string;
                text: string;
                text_sha256: string;
                actor_id: string;
                created_at: string;
            } | {
                /** @constant */
                kind: "step_guidance";
                /** @constant */
                source: "human";
                stage: components["schemas"]["ProcessingStageV2"];
                text: string;
            } | {
                /** @constant */
                kind: "answer";
                /** @constant */
                source: "human";
                question_id: string;
                answer_id: string;
                subject_id: string | null;
                actor_id: string;
                answered_at: string;
                steps: {
                    step_id: string;
                    prompt: string;
                    value: string;
                }[];
            } | {
                /** @constant */
                kind: "correction";
                source: "human" | "agent";
                observation_id: string;
                lot_id: string | null;
                before: components["schemas"]["EvidenceReadings"] | null;
                after: components["schemas"]["EvidenceReadings"];
                earlier_known: boolean;
                actor_id: string | null;
                corrected_at: string | null;
                revision: string | null;
            } | {
                /** @constant */
                kind: "lot_edit";
                /** @constant */
                source: "human";
                edit_id: string;
                lot_id: string;
                /** Format: int64 */
                lot_revision: string;
                label: string;
                quantity: components["schemas"]["CaptureQuantity"];
                part_subject_id: string | null;
                excluded: {
                    reason: string;
                    at: string;
                } | null;
            } | {
                /** @constant */
                kind: "question";
                question_id: string;
                job_id: string;
                subject_id: string | null;
                fields: components["schemas"]["ProcessingField"][];
                state: "open" | "answered" | "superseded";
                title: string;
                steps: {
                    id: string;
                    prompt: string;
                    assumption: string;
                }[];
                answer_id: string | null;
            } | {
                /** @constant */
                kind: "evidence";
                evidence_id: string;
                version_id: string;
                sha256: string;
                media_type: string;
                label: string | null;
                regions: {
                    observation_id: string;
                    page: number;
                    region: components["schemas"]["EvidenceRegion"];
                    lot_id: string | null;
                }[];
            } | {
                /** @constant */
                kind: "observation";
                observation: components["schemas"]["CaptureEvidenceObservation"];
            } | {
                /** @constant */
                kind: "lot";
                lot_id: string;
                label: string;
                origin: "agent" | "operator";
                operator_edited: boolean;
                retired: boolean;
                excluded: {
                    reason: string;
                    at: string;
                } | null;
                reexamine: boolean;
                reexamine_reasons: {
                    reason: "observation_edited" | "same_item_changed";
                    observation_id: string;
                    /** Format: int64 */
                    revision: string;
                }[];
                reexamine_reasons_omitted: number;
                part_subject_id: string | null;
                estimated_quantity: string | null;
                quantity_basis: string | null;
                observation_set_version: string | null;
                observation_ids: string[];
                suggested_observation_ids: string[];
            } | {
                /** @constant */
                kind: "part";
                part_subject_id: string;
                label: string;
                /** Format: int64 */
                revision: string;
            } | {
                /** @constant */
                kind: "identity";
                proposal_id: string;
                stale: boolean;
                proposal: components["schemas"]["ExamineIdentityV2"] | components["schemas"]["ResearchIdentityV1"];
            } | {
                /** @constant */
                kind: "facts";
                proposal_id: string;
                stale: boolean;
                proposal: components["schemas"]["ExamineFactsV1"];
            } | {
                /** @constant */
                kind: "values";
                lot_id: string;
                values: [
                    {
                        /** @constant */
                        field: "quantity";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "quantity";
                        value: string | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "quantity";
                        value: string;
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "quantity";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    },
                    {
                        /** @constant */
                        field: "packaging";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "packaging";
                        value: components["schemas"]["StockPackaging"] | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "packaging";
                        value: {
                            kind: string;
                            seal?: "sealed" | "unsealed" | "resealed" | "opened" | "partially opened" | "damaged" | "unknown";
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "packaging";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    },
                    {
                        /** @constant */
                        field: "date_code";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "date_code";
                        value: string | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "date_code";
                        value: string;
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "date_code";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    },
                    {
                        /** @constant */
                        field: "condition";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "condition";
                        value: ("ok" | "unopened" | "attention" | "damaged" | "quarantined") | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "condition";
                        value: string;
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "condition";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    }
                ];
            } | {
                /** @constant */
                kind: "vocabulary";
                reference: {
                    observation_id: string;
                    target_context_id: string;
                    model: "category" | "parameter_template" | "category_parameter" | "company";
                    /** Format: int64 */
                    pk: string;
                };
                label: string;
                mapping?: components["schemas"]["InventoryMapping"];
                path?: string;
            } | {
                /** @constant */
                kind: "keep_out";
                observation_id: string;
                lot_id: string | null;
                evidence_version_id: string;
                page: number;
                region: components["schemas"]["EvidenceRegion"];
                markings: string[];
            } | {
                /** @constant */
                kind: "match";
                match: components["schemas"]["MatchLot"];
            } | {
                /** @constant */
                kind: "dropped_amendment";
                /** @constant */
                use: "context_only";
                lot_id: string;
                proposal_id: string;
                stale_reason: "source_superseded" | "evidence_removed" | "answer_received" | "operator_correction" | "lot_regrouped" | "subject_retired";
                fields: ("mpn" | "manufacturer" | "aliases" | "cross_references" | "resolution" | "match_notes")[];
                proposal: components["schemas"]["ResearchIdentityV1"] | null;
                withheld: "evidence_deleted" | "evidence_unchecked" | null;
            })[];
        };
        SessionBriefPage: {
            view: "sealed" | "current";
            stage: components["schemas"]["ProcessingStageV2"];
            lot_id: string | null;
            /** Format: int64 */
            revision: string;
            sha256: string;
            sections: {
                name: "batch" | "human" | "asked" | "evidence" | "match" | "observations" | "lots" | "parts" | "identity" | "vocabulary" | "keep_out";
                count: number;
            }[];
            page: number;
            page_count: number;
            entries: ({
                /** @constant */
                kind: "batch";
                batch_id: string;
                title: string;
                defaults: components["schemas"]["CaptureDefaults"];
                web: {
                    public_pages: boolean;
                    prefer_datasheets: boolean;
                };
            } | {
                /** @constant */
                kind: "instruction";
                instruction_id: string;
                group_id: string | null;
                text: string;
            } | {
                /** @constant */
                kind: "note";
                /** @constant */
                source: "human";
                note_id: string;
                subject_id: string | null;
                evidence_id: string | null;
                group_id: string | null;
                text: string;
                text_sha256: string;
                actor_id: string;
                created_at: string;
            } | {
                /** @constant */
                kind: "setting_note";
                /** @constant */
                source: "human";
                scope: "batch" | "order";
                /** Format: int64 */
                version: string;
                text: string;
                text_sha256: string;
                actor_id: string;
                created_at: string;
            } | {
                /** @constant */
                kind: "step_guidance";
                /** @constant */
                source: "human";
                stage: components["schemas"]["ProcessingStageV2"];
                text: string;
            } | {
                /** @constant */
                kind: "answer";
                /** @constant */
                source: "human";
                question_id: string;
                answer_id: string;
                subject_id: string | null;
                actor_id: string;
                answered_at: string;
                steps: {
                    step_id: string;
                    prompt: string;
                    value: string;
                }[];
            } | {
                /** @constant */
                kind: "correction";
                source: "human" | "agent";
                observation_id: string;
                lot_id: string | null;
                before: components["schemas"]["EvidenceReadings"] | null;
                after: components["schemas"]["EvidenceReadings"];
                earlier_known: boolean;
                actor_id: string | null;
                corrected_at: string | null;
                revision: string | null;
            } | {
                /** @constant */
                kind: "lot_edit";
                /** @constant */
                source: "human";
                edit_id: string;
                lot_id: string;
                /** Format: int64 */
                lot_revision: string;
                label: string;
                quantity: components["schemas"]["CaptureQuantity"];
                part_subject_id: string | null;
                excluded: {
                    reason: string;
                    at: string;
                } | null;
            } | {
                /** @constant */
                kind: "question";
                question_id: string;
                job_id: string;
                subject_id: string | null;
                fields: components["schemas"]["ProcessingField"][];
                state: "open" | "answered" | "superseded";
                title: string;
                steps: {
                    id: string;
                    prompt: string;
                    assumption: string;
                }[];
                answer_id: string | null;
            } | {
                /** @constant */
                kind: "evidence";
                evidence_id: string;
                version_id: string;
                sha256: string;
                media_type: string;
                label: string | null;
                regions: {
                    observation_id: string;
                    page: number;
                    region: components["schemas"]["EvidenceRegion"];
                    lot_id: string | null;
                }[];
            } | {
                /** @constant */
                kind: "observation";
                observation: components["schemas"]["CaptureEvidenceObservation"];
            } | {
                /** @constant */
                kind: "lot";
                lot_id: string;
                label: string;
                origin: "agent" | "operator";
                operator_edited: boolean;
                retired: boolean;
                excluded: {
                    reason: string;
                    at: string;
                } | null;
                reexamine: boolean;
                reexamine_reasons: {
                    reason: "observation_edited" | "same_item_changed";
                    observation_id: string;
                    /** Format: int64 */
                    revision: string;
                }[];
                reexamine_reasons_omitted: number;
                part_subject_id: string | null;
                estimated_quantity: string | null;
                quantity_basis: string | null;
                observation_set_version: string | null;
                observation_ids: string[];
                suggested_observation_ids: string[];
            } | {
                /** @constant */
                kind: "part";
                part_subject_id: string;
                label: string;
                /** Format: int64 */
                revision: string;
            } | {
                /** @constant */
                kind: "identity";
                proposal_id: string;
                stale: boolean;
                proposal: components["schemas"]["ExamineIdentityV2"] | components["schemas"]["ResearchIdentityV1"];
            } | {
                /** @constant */
                kind: "facts";
                proposal_id: string;
                stale: boolean;
                proposal: components["schemas"]["ExamineFactsV1"];
            } | {
                /** @constant */
                kind: "values";
                lot_id: string;
                values: [
                    {
                        /** @constant */
                        field: "quantity";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "quantity";
                        value: string | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "quantity";
                        value: string;
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "quantity";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    },
                    {
                        /** @constant */
                        field: "packaging";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "packaging";
                        value: components["schemas"]["StockPackaging"] | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "packaging";
                        value: {
                            kind: string;
                            seal?: "sealed" | "unsealed" | "resealed" | "opened" | "partially opened" | "damaged" | "unknown";
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "packaging";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    },
                    {
                        /** @constant */
                        field: "date_code";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "date_code";
                        value: string | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "date_code";
                        value: string;
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "date_code";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    },
                    {
                        /** @constant */
                        field: "condition";
                        value: null;
                        from: null;
                        /** @constant */
                        used: "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "condition";
                        value: ("ok" | "unopened" | "attention" | "damaged" | "quarantined") | {
                            /** @constant */
                            cleared: true;
                        } | {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "operator";
                        };
                        /** @constant */
                        used: "accepted";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "condition";
                        value: string;
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "accepted" | "provisional" | "held" | "blank";
                        ref: string;
                    } | {
                        /** @constant */
                        field: "condition";
                        value: {
                            /** @constant */
                            unknown: true;
                        };
                        from: {
                            /** @constant */
                            kind: "agent";
                            /** @constant */
                            stage: "examine";
                            proposal_id: string;
                        };
                        used: "held" | "blank";
                        ref: string;
                    }
                ];
            } | {
                /** @constant */
                kind: "vocabulary";
                reference: {
                    observation_id: string;
                    target_context_id: string;
                    model: "category" | "parameter_template" | "category_parameter" | "company";
                    /** Format: int64 */
                    pk: string;
                };
                label: string;
                mapping?: components["schemas"]["InventoryMapping"];
                path?: string;
            } | {
                /** @constant */
                kind: "keep_out";
                observation_id: string;
                lot_id: string | null;
                evidence_version_id: string;
                page: number;
                region: components["schemas"]["EvidenceRegion"];
                markings: string[];
            } | {
                /** @constant */
                kind: "match";
                match: components["schemas"]["MatchLot"];
            } | {
                /** @constant */
                kind: "dropped_amendment";
                /** @constant */
                use: "context_only";
                lot_id: string;
                proposal_id: string;
                stale_reason: "source_superseded" | "evidence_removed" | "answer_received" | "operator_correction" | "lot_regrouped" | "subject_retired";
                fields: ("mpn" | "manufacturer" | "aliases" | "cross_references" | "resolution" | "match_notes")[];
                proposal: components["schemas"]["ResearchIdentityV1"] | null;
                withheld: "evidence_deleted" | "evidence_unchecked" | null;
            })[];
            next_page_token: string | null;
            newer: {
                /** Format: int64 */
                revision: string;
            } | null;
        };
        SessionReadLotArgs: {
            lot_id: string;
            /** Format: int64 */
            revision?: string;
            page_token?: string;
        };
        SessionReadBriefBatchArgs: {
            /** Format: int64 */
            revision?: string;
            page_token?: string;
        };
        SessionReadGuideArgs: {
            section?: string;
        };
        SessionReadVocabularyArgs: {
            kind?: "category" | "parameter_template" | "category_parameter" | "company";
            search?: string;
            page_token?: string;
            /** Format: int64 */
            pk?: string;
            /** Format: int64 */
            category?: string;
        };
        CatalogueLookup: {
            /** @constant */
            state: "searched";
            /** @constant */
            kind: "category";
            results: {
                /** Format: int64 */
                pk: string;
                name: string;
                reference?: {
                    observation_id: string;
                    target_context_id: string;
                    model: "category" | "parameter_template" | "category_parameter" | "company";
                    /** Format: int64 */
                    pk: string;
                };
                path: string;
                /** @constant */
                parent_only?: true;
            }[];
            total: number;
        } | {
            /** @constant */
            state: "searched";
            /** @constant */
            kind: "company";
            results: {
                /** Format: int64 */
                pk: string;
                name: string;
                reference?: {
                    observation_id: string;
                    target_context_id: string;
                    model: "category" | "parameter_template" | "category_parameter" | "company";
                    /** Format: int64 */
                    pk: string;
                };
                /** @constant */
                not_manufacturer?: true;
            }[];
            total: number;
        } | {
            /** @constant */
            state: "searched";
            /** @constant */
            kind: "parameter_template";
            results: {
                /** Format: int64 */
                pk: string;
                name: string;
                reference?: {
                    observation_id: string;
                    target_context_id: string;
                    model: "category" | "parameter_template" | "category_parameter" | "company";
                    /** Format: int64 */
                    pk: string;
                };
                units?: string;
                /** @constant */
                unusable?: true;
            }[];
            total: number;
        } | {
            /** @constant */
            state: "searched";
            /** @constant */
            kind: "category_parameter";
            results: {
                /** Format: int64 */
                pk: string;
                name: string;
                reference?: {
                    observation_id: string;
                    target_context_id: string;
                    model: "category" | "parameter_template" | "category_parameter" | "company";
                    /** Format: int64 */
                    pk: string;
                };
                units?: string;
                /** @constant */
                unusable?: true;
                /** Format: int64 */
                template: string;
                template_reference?: {
                    observation_id: string;
                    target_context_id: string;
                    model: "category" | "parameter_template" | "category_parameter" | "company";
                    /** Format: int64 */
                    pk: string;
                };
                /** @constant */
                inherited?: true;
            }[];
            total: number;
        } | {
            /** @constant */
            state: "not_searched";
            reason: "unavailable" | "limit_reached";
        };
        SessionReadTagsArgs: {
            search?: string;
        };
        TagLookup: {
            /** @constant */
            state: "searched";
            names: string[];
            total: number;
        } | {
            /** @constant */
            state: "not_searched";
            reason: "unavailable" | "limit_reached";
        };
        ProcessingInputV7: {
            /** @constant */
            schema_version: "bench-intake-input/7";
            batch_id: string;
            source_id: string;
            /** Format: int64 */
            capture_revision: string;
            defaults: components["schemas"]["CaptureDefaults"];
            notes: {
                id: string;
                subject_id: string | null;
                text: string;
                actor_id: string;
                created_at: string;
                /** @constant */
                producer: "human";
            }[];
            observations: components["schemas"]["CaptureObservation"][];
            instruction_sha256: string;
            media: {
                manifest: string;
                sha256: string;
            };
            pinned_proposal_ids: string[];
            web: {
                public_pages: boolean;
                prefer_datasheets: boolean;
            };
            part_description_style?: string;
            stage_instructions?: string;
            /** @constant */
            session_route: "local";
            /** @constant */
            profile_id: "synthetic-session/1";
            /** @constant */
            instruction_version: "synthetic-session/1";
            agent: null;
            settings_revision: null;
            /** @constant */
            tool_profile_version: "native-session-stage-tools/1";
            stage_instructions_sha256: string;
            brief: components["schemas"]["SealedBrief"];
            /** @constant */
            stage: "examine";
            subject_id: null;
            subject: null;
            linked_part: null;
        } | {
            /** @constant */
            schema_version: "bench-intake-input/7";
            batch_id: string;
            source_id: string;
            /** Format: int64 */
            capture_revision: string;
            defaults: components["schemas"]["CaptureDefaults"];
            notes: {
                id: string;
                subject_id: string | null;
                text: string;
                actor_id: string;
                created_at: string;
                /** @constant */
                producer: "human";
            }[];
            observations: components["schemas"]["CaptureObservation"][];
            instruction_sha256: string;
            media: {
                manifest: string;
                sha256: string;
            };
            pinned_proposal_ids: string[];
            web: {
                public_pages: boolean;
                prefer_datasheets: boolean;
            };
            part_description_style?: string;
            stage_instructions?: string;
            /** @constant */
            session_route: "local";
            /** @constant */
            profile_id: "synthetic-session/1";
            /** @constant */
            instruction_version: "synthetic-session/1";
            agent: null;
            settings_revision: null;
            /** @constant */
            tool_profile_version: "native-session-stage-tools/1";
            stage_instructions_sha256: string;
            brief: components["schemas"]["SealedBrief"];
            stage: components["schemas"]["ProcessingStage"];
            subject_id: string;
            subject: {
                id: string;
                label: string;
                /** Format: int64 */
                revision: string;
                contribution_key: string;
                part_subject_id: string | null;
                quantity: components["schemas"]["CaptureQuantity"];
                location: components["schemas"]["CaptureLocation"];
                retired: boolean;
                origin: "operator" | "agent";
                agent_session_id: string | null;
                operator_edited: boolean;
                reexamine: boolean;
                excluded?: {
                    reason: string;
                    at: string;
                };
                formed_at: string;
                estimated_quantity?: string;
                quantity_basis?: string;
                evidence_observation_ids: string[];
                observation_set_version: string | null;
            } | {
                id: string;
                label: string;
                /** Format: int64 */
                revision: string;
                choice: components["schemas"]["CapturePartChoice"];
                location?: components["schemas"]["CaptureAssignedLocation"];
            };
            linked_part: {
                id: string;
                label: string;
                /** Format: int64 */
                revision: string;
                choice: components["schemas"]["CapturePartChoice"];
                location?: components["schemas"]["CaptureAssignedLocation"];
            } | null;
            match: components["schemas"]["SealedMatch"];
            group?: {
                lot_ids: string[];
                lots_per_session: number;
            };
        } | {
            /** @constant */
            schema_version: "bench-intake-input/7";
            batch_id: string;
            source_id: string;
            /** Format: int64 */
            capture_revision: string;
            defaults: components["schemas"]["CaptureDefaults"];
            notes: {
                id: string;
                subject_id: string | null;
                text: string;
                actor_id: string;
                created_at: string;
                /** @constant */
                producer: "human";
            }[];
            observations: components["schemas"]["CaptureObservation"][];
            instruction_sha256: string;
            media: {
                manifest: string;
                sha256: string;
            };
            pinned_proposal_ids: string[];
            web: {
                public_pages: boolean;
                prefer_datasheets: boolean;
            };
            part_description_style?: string;
            stage_instructions?: string;
            /** @constant */
            session_route: "bridge";
            /** @constant */
            profile_id: "shared-vm-agent/4";
            /** @constant */
            instruction_version: "shared-vm-agent/4";
            agent: components["schemas"]["AgentSelection"];
            /** Format: int64 */
            settings_revision: string;
            /** @constant */
            tool_profile_version: "native-session-stage-tools/1";
            stage_instructions_sha256: string;
            brief: components["schemas"]["SealedBrief"];
            /** @constant */
            stage: "examine";
            subject_id: null;
            subject: null;
            linked_part: null;
        } | {
            /** @constant */
            schema_version: "bench-intake-input/7";
            batch_id: string;
            source_id: string;
            /** Format: int64 */
            capture_revision: string;
            defaults: components["schemas"]["CaptureDefaults"];
            notes: {
                id: string;
                subject_id: string | null;
                text: string;
                actor_id: string;
                created_at: string;
                /** @constant */
                producer: "human";
            }[];
            observations: components["schemas"]["CaptureObservation"][];
            instruction_sha256: string;
            media: {
                manifest: string;
                sha256: string;
            };
            pinned_proposal_ids: string[];
            web: {
                public_pages: boolean;
                prefer_datasheets: boolean;
            };
            part_description_style?: string;
            stage_instructions?: string;
            /** @constant */
            session_route: "bridge";
            /** @constant */
            profile_id: "shared-vm-agent/4";
            /** @constant */
            instruction_version: "shared-vm-agent/4";
            agent: components["schemas"]["AgentSelection"];
            /** Format: int64 */
            settings_revision: string;
            /** @constant */
            tool_profile_version: "native-session-stage-tools/1";
            stage_instructions_sha256: string;
            brief: components["schemas"]["SealedBrief"];
            stage: components["schemas"]["ProcessingStage"];
            subject_id: string;
            subject: {
                id: string;
                label: string;
                /** Format: int64 */
                revision: string;
                contribution_key: string;
                part_subject_id: string | null;
                quantity: components["schemas"]["CaptureQuantity"];
                location: components["schemas"]["CaptureLocation"];
                retired: boolean;
                origin: "operator" | "agent";
                agent_session_id: string | null;
                operator_edited: boolean;
                reexamine: boolean;
                excluded?: {
                    reason: string;
                    at: string;
                };
                formed_at: string;
                estimated_quantity?: string;
                quantity_basis?: string;
                evidence_observation_ids: string[];
                observation_set_version: string | null;
            } | {
                id: string;
                label: string;
                /** Format: int64 */
                revision: string;
                choice: components["schemas"]["CapturePartChoice"];
                location?: components["schemas"]["CaptureAssignedLocation"];
            };
            linked_part: {
                id: string;
                label: string;
                /** Format: int64 */
                revision: string;
                choice: components["schemas"]["CapturePartChoice"];
                location?: components["schemas"]["CaptureAssignedLocation"];
            } | null;
            match: components["schemas"]["SealedMatch"];
            group?: {
                lot_ids: string[];
                lots_per_session: number;
            };
        } | {
            /** @constant */
            schema_version: "bench-intake-input/7";
            batch_id: string;
            source_id: string;
            /** Format: int64 */
            capture_revision: string;
            defaults: components["schemas"]["CaptureDefaults"];
            notes: {
                id: string;
                subject_id: string | null;
                text: string;
                actor_id: string;
                created_at: string;
                /** @constant */
                producer: "human";
            }[];
            observations: components["schemas"]["CaptureObservation"][];
            instruction_sha256: string;
            media: {
                manifest: string;
                sha256: string;
            };
            pinned_proposal_ids: string[];
            web: {
                public_pages: boolean;
                prefer_datasheets: boolean;
            };
            part_description_style?: string;
            stage_instructions?: string;
            /** @constant */
            session_route: "local";
            /** @constant */
            profile_id: "native-agent/3";
            /** @constant */
            instruction_version: "native-agent/3";
            agent: components["schemas"]["AgentSelection"];
            /** Format: int64 */
            settings_revision: string;
            /** @constant */
            tool_profile_version: "native-session-stage-tools/1";
            stage_instructions_sha256: string;
            brief: components["schemas"]["SealedBrief"];
            /** @constant */
            stage: "examine";
            subject_id: null;
            subject: null;
            linked_part: null;
        } | {
            /** @constant */
            schema_version: "bench-intake-input/7";
            batch_id: string;
            source_id: string;
            /** Format: int64 */
            capture_revision: string;
            defaults: components["schemas"]["CaptureDefaults"];
            notes: {
                id: string;
                subject_id: string | null;
                text: string;
                actor_id: string;
                created_at: string;
                /** @constant */
                producer: "human";
            }[];
            observations: components["schemas"]["CaptureObservation"][];
            instruction_sha256: string;
            media: {
                manifest: string;
                sha256: string;
            };
            pinned_proposal_ids: string[];
            web: {
                public_pages: boolean;
                prefer_datasheets: boolean;
            };
            part_description_style?: string;
            stage_instructions?: string;
            /** @constant */
            session_route: "local";
            /** @constant */
            profile_id: "native-agent/3";
            /** @constant */
            instruction_version: "native-agent/3";
            agent: components["schemas"]["AgentSelection"];
            /** Format: int64 */
            settings_revision: string;
            /** @constant */
            tool_profile_version: "native-session-stage-tools/1";
            stage_instructions_sha256: string;
            brief: components["schemas"]["SealedBrief"];
            stage: components["schemas"]["ProcessingStage"];
            subject_id: string;
            subject: {
                id: string;
                label: string;
                /** Format: int64 */
                revision: string;
                contribution_key: string;
                part_subject_id: string | null;
                quantity: components["schemas"]["CaptureQuantity"];
                location: components["schemas"]["CaptureLocation"];
                retired: boolean;
                origin: "operator" | "agent";
                agent_session_id: string | null;
                operator_edited: boolean;
                reexamine: boolean;
                excluded?: {
                    reason: string;
                    at: string;
                };
                formed_at: string;
                estimated_quantity?: string;
                quantity_basis?: string;
                evidence_observation_ids: string[];
                observation_set_version: string | null;
            } | {
                id: string;
                label: string;
                /** Format: int64 */
                revision: string;
                choice: components["schemas"]["CapturePartChoice"];
                location?: components["schemas"]["CaptureAssignedLocation"];
            };
            linked_part: {
                id: string;
                label: string;
                /** Format: int64 */
                revision: string;
                choice: components["schemas"]["CapturePartChoice"];
                location?: components["schemas"]["CaptureAssignedLocation"];
            } | null;
            match: components["schemas"]["SealedMatch"];
            group?: {
                lot_ids: string[];
                lots_per_session: number;
            };
        };
        StageMode: {
            /** @constant */
            stage: "research";
            /** @constant */
            mode: "identify";
        } | {
            /** @constant */
            stage: "research";
            /** @constant */
            mode: "full";
        } | {
            /** @constant */
            stage: "research";
            /** @constant */
            mode: "gaps";
            fields: ("datasheet" | "parameters")[];
        } | {
            /** @constant */
            stage: "images";
            /** @constant */
            mode: "full";
        } | {
            /** @constant */
            stage: "images";
            /** @constant */
            mode: "stock";
            part_image: boolean;
        };
        MatchOutcome: {
            /** @constant */
            schema_version: "bench-intake-match-outcome/1";
            lot_id: string;
            /** Format: int64 */
            revision: string;
            basis: {
                /** @constant */
                kind: "clear";
            } | {
                /** @constant */
                kind: "decision";
                decision: "new_part" | "fill_gaps" | "add_stock" | "already_imported";
            };
            research: {
                /** @constant */
                stage: "research";
                /** @constant */
                mode: "full";
            } | {
                /** @constant */
                stage: "research";
                /** @constant */
                mode: "gaps";
                fields: ("datasheet" | "parameters")[];
            } | {
                /** @constant */
                stage: "research";
                /** @constant */
                mode: "skipped";
            };
            images: {
                /** @constant */
                stage: "images";
                /** @constant */
                mode: "full";
            } | {
                /** @constant */
                stage: "images";
                /** @constant */
                mode: "stock";
                part_image: boolean;
            } | {
                /** @constant */
                stage: "images";
                /** @constant */
                mode: "waiting";
            } | {
                /** @constant */
                stage: "images";
                /** @constant */
                mode: "skipped";
            };
        } | {
            /** @constant */
            schema_version: "bench-intake-match-outcome/1";
            lot_id: string;
            /** Format: int64 */
            revision: string;
            basis: {
                /** @constant */
                kind: "identify";
            };
            research: {
                /** @constant */
                stage: "research";
                /** @constant */
                mode: "identify";
            };
            images: {
                /** @constant */
                stage: "images";
                /** @constant */
                mode: "waiting";
            };
        };
        MatchBinding: {
            part_subject_id: string | null;
            part_pk: string | null;
            operator: boolean;
            draft: string | null;
        };
        SealedMatch: {
            outcome: {
                /** Format: int64 */
                revision: string;
                basis: {
                    /** @constant */
                    kind: "clear";
                } | {
                    /** @constant */
                    kind: "decision";
                    decision: "new_part" | "fill_gaps" | "add_stock" | "already_imported";
                } | {
                    /** @constant */
                    kind: "identify";
                };
            } | null;
            mode: components["schemas"]["StageMode"];
            binding?: components["schemas"]["MatchBinding"];
            /** Format: int64 */
            identity_revision?: string;
        };
        MatchKey: {
            /** @constant */
            kind: "mpn";
            mpn: string;
            manufacturer?: string;
            /** Format: int64 */
            manufacturer_pk?: string;
        } | {
            /** @constant */
            kind: "type";
            type: string;
            manufacturer: string;
        } | {
            /** @constant */
            kind: "nsn";
            nsn: string;
        } | {
            /** @constant */
            kind: "ipn";
            ipn: string;
        } | {
            /** @constant */
            kind: "sku";
            sku: string;
            supplier?: string;
            /** Format: int64 */
            supplier_pk?: string;
            /** @constant */
            house_number?: true;
        } | {
            /** @constant */
            kind: "batch_code";
            batch_code: string;
        };
        MatchIdentity: {
            /** @constant */
            kind: "examine";
            proposal_id: string;
            amendments?: string[];
            notes?: string[];
        } | {
            /** @constant */
            kind: "operator";
            /** Format: int64 */
            revision: string;
            amendments?: string[];
            notes?: string[];
        };
        MatchCandidate: {
            /** @constant */
            kind: "part";
            part: {
                /** Format: int64 */
                pk: string;
                name: string;
                ipn?: string;
                has_image: boolean;
            };
            verdict: "exact" | "possible" | "duplicate";
            matched_by: {
                key: components["schemas"]["MatchKey"];
                reason: "mpn_and_manufacturer" | "mpn_only" | "type_and_manufacturer" | "nsn_stock_tag" | "ipn" | "sku" | "batch_code" | "name";
            }[];
            missing: ({
                /** @constant */
                kind: "datasheet";
            } | {
                /** @constant */
                kind: "part_image";
            } | {
                /** @constant */
                kind: "manufacturer_part";
            } | {
                /** @constant */
                kind: "supplier_part";
            } | {
                /** @constant */
                kind: "parameter";
                /** Format: int64 */
                template: string;
                name?: string;
            })[];
            parameters_known: boolean;
            /** @constant */
            company_parts_apply?: false;
            stock: {
                /** Format: int64 */
                pk: string;
                batch: string;
                quantity: string | "0";
            }[];
            stock_locations?: {
                /** Format: int64 */
                pk: string;
            }[];
        } | {
            /** @constant */
            kind: "lot";
            batch_id: string;
            batch_title: string;
            lot_id: string;
            lot_label: string;
            matched_by: {
                key: components["schemas"]["MatchKey"];
                reason: "mpn_and_manufacturer" | "mpn_only" | "type_and_manufacturer" | "nsn_stock_tag" | "ipn" | "sku" | "batch_code" | "name";
            }[];
        };
        MatchLot: {
            lot_id: string;
            identity: components["schemas"]["MatchIdentity"];
            /** Format: int64 */
            identity_revision?: string;
            merged?: {
                field: "mpn" | "manufacturer" | "alias";
                value: string;
                kind?: "mpn" | "manufacturer" | "nsn" | "ipn" | "sku" | "batch_code" | "house_number" | "packaging_code" | "distributor_code" | "cross_reference" | "alternate_marking";
                stage: "examine" | "research" | "operator";
                proposal_id?: string;
            }[];
            state: "searching" | "unavailable" | "clear" | "question" | "decided" | "held" | "identifying";
            /** Format: int64 */
            generation: string;
            settled_generation: string | "0";
            keys: components["schemas"]["MatchKey"][];
            searchable: boolean;
            verdict?: "none" | "exact" | "possible" | "duplicate";
            candidates: components["schemas"]["MatchCandidate"][];
            contribution?: {
                /** @constant */
                readable: true;
                run_id: string;
                batch_id: string;
                stock: "created" | "not_created" | "uncertain" | "deleted" | "unavailable";
            } | {
                /** @constant */
                readable: false;
            };
            outcome?: components["schemas"]["MatchOutcome"];
            target?: {
                /** Format: int64 */
                part_pk: string;
                name: string;
            };
            waits: components["schemas"]["ProcessingStage"][];
            question_id?: string;
            label_suggestion?: {
                label: string;
                proposal_id: string;
            };
            searched_at?: string;
            decided_at?: string;
        };
        MatchQuestion: {
            id: string;
            lot_id: string;
            /** Format: int64 */
            revision: string;
            state: "open" | "answered" | "superseded";
            kind: "candidates" | "contribution" | "unresolved" | "target_lost" | "conflict";
            title: string;
            reason: string;
            steps: components["schemas"]["QuestionStep"][];
            keys: components["schemas"]["MatchKey"][];
            candidates: components["schemas"]["MatchCandidate"][];
            notes: {
                stage: "examine" | "research";
                kind: "alias" | "relation" | "negative";
                text: string;
            }[];
            contribution?: {
                /** @constant */
                readable: true;
                run_id: string;
                batch_id: string;
                stock: "created" | "not_created" | "uncertain" | "deleted" | "unavailable";
            } | {
                /** @constant */
                readable: false;
            };
            asked_at: string;
            answer?: {
                answered_at: string;
                decision?: "new_part" | "fill_gaps" | "add_stock" | "already_imported";
                /** Format: int64 */
                part_pk?: string;
                text?: string;
                /** @constant */
                batch?: true;
            };
        };
        BatchMatch: {
            batch_id: string;
            /** Format: int64 */
            capture_revision: string;
            lots: components["schemas"]["MatchLot"][];
            questions: components["schemas"]["MatchQuestion"][];
        };
        MatchWork: {
            examine: {
                questions: number;
                waiting_questions: number;
                searching: number;
                unavailable: number;
                unsettled: number;
            };
            research: {
                questions: number;
                waiting_questions: number;
                searching: number;
                unavailable: number;
                unsettled: number;
            };
            open_questions: number;
            held: {
                research: {
                    choice: number;
                    other: number;
                };
                images: {
                    choice: number;
                    other: number;
                };
            };
            /** @constant */
            archived_batch?: true;
        };
        MatchAnswer: {
            /** Format: int64 */
            expected_question_revision: string;
            steps: {
                step_id: string;
                value: components["schemas"]["QuestionStepValue"];
            }[];
        };
        MatchBatchAnswer: {
            answers: {
                question_id: string;
                /** Format: int64 */
                expected_question_revision: string;
                option_id: string;
            }[];
        };
        MatchAnswerReceipt: {
            batch_id: string;
            question_ids: string[];
            /** Format: int64 */
            capture_revision: string;
        };
        MatchCheck: {
            lot_ids: string[];
        } | {
            /** @constant */
            scope: "batch";
        };
        MatchReopen: Record<string, never>;
        MatchCheckReceipt: {
            batch_id: string;
            lots: {
                lot_id: string;
                /** Format: int64 */
                generation: string;
            }[];
        };
        ProcessingImageCrop: {
            index: number;
            role: "part_image" | "stock_image" | "extra";
            recipe: {
                /** @constant */
                version: "bench-intake-view/2";
                source_version_id: string;
                source_digest: string;
                page: number;
                page_width: number;
                page_height: number;
                view: {
                    region: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    quarter_turns: number;
                    straighten_millidegrees: number;
                };
                light: {
                    white_balance: boolean;
                    contrast_clip_permille: number | null;
                    gamma_thousandths: number | null;
                    sharpen: boolean;
                };
            };
            flags: string[];
            state: "preparing" | "ready" | "failed" | "removed";
            evidence_id: string;
            evidence_label: string;
            document: boolean;
            sizes: {
                size: "thumb" | "card" | "view" | "full";
                width: number;
                height: number;
            }[];
        };
        ProcessingImagesProposal: {
            proposal_id: string;
            job_id: string;
            attempt_id: string;
            lot_id: string;
            summary: string;
            created_at: string;
            stale: boolean;
            crops: components["schemas"]["ProcessingImageCrop"][];
        };
        ProcessingImageSelectionItem: {
            version_id: string;
            recipe: {
                /** @constant */
                version: "bench-intake-view/2";
                source_version_id: string;
                source_digest: string;
                page: number;
                page_width: number;
                page_height: number;
                view: {
                    region: {
                        x: number;
                        y: number;
                        width: number;
                        height: number;
                    };
                    quarter_turns: number;
                    straighten_millidegrees: number;
                };
                light: {
                    white_balance: boolean;
                    contrast_clip_permille: number | null;
                    gamma_thousandths: number | null;
                    sharpen: boolean;
                };
            };
            state: "queued" | "ready" | "unsupported" | "encrypted" | "malformed" | "limit_exceeded" | "interrupted";
        };
        ProcessingImageSelection: {
            lot_id: string;
            /** Format: int64 */
            revision: string;
            part_image: components["schemas"]["ProcessingImageSelectionItem"] | null;
            stock_images: components["schemas"]["ProcessingImageSelectionItem"][];
        };
        ProcessingImagesReview: {
            /** Format: int64 */
            media_revision: string;
            proposals: components["schemas"]["ProcessingImagesProposal"][];
            selections: components["schemas"]["ProcessingImageSelection"][];
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export type operations = Record<string, never>;

export type BatchCreate = components['schemas']['BatchCreate']
export type LotCreate = components['schemas']['LotCreate']
export type PartSelection = components['schemas']['PartSelection']
export type LotSelection = components['schemas']['LotSelection']
export type Preparation = components['schemas']['Preparation']
export type Approval = components['schemas']['Approval']
export type Cancellation = components['schemas']['Cancellation']
export type RunSnapshot = components['schemas']['RunSnapshot']
export type WorkerEnvelope = components['schemas']['WorkerEnvelope']
export type ErrorDto = components['schemas']['ErrorDto']
export type Health = components['schemas']['Health']
export type Bootstrap = components['schemas']['Bootstrap']
export type SignInStart = components['schemas']['SignInStart']
export type SignInStarted = components['schemas']['SignInStarted']
export type SignInActivity = components['schemas']['SignInActivity']
export type SignInChecked = components['schemas']['SignInChecked']
export type SignedOut = components['schemas']['SignedOut']
export type CaptureSettingsIntent = components['schemas']['CaptureSettingsIntent']
export type CaptureSettingsIntentRecord = components['schemas']['CaptureSettingsIntentRecord']
export type CaptureSettingNoteRecord = components['schemas']['CaptureSettingNoteRecord']
export type CaptureReferenceDraft = components['schemas']['CaptureReferenceDraft']
export type CaptureReferenceDraftRecord = components['schemas']['CaptureReferenceDraftRecord']
export type CaptureDefaultLocationSetting = components['schemas']['CaptureDefaultLocationSetting']
export type StockPackaging = components['schemas']['StockPackaging']
export type StockPrice = components['schemas']['StockPrice']
export type CaptureLotStock = components['schemas']['CaptureLotStock']
export type CaptureLotStockEdit = components['schemas']['CaptureLotStockEdit']
export type CaptureStockDefaults = components['schemas']['CaptureStockDefaults']
export type CaptureStockDefaultsEdit = components['schemas']['CaptureStockDefaultsEdit']
export type CaptureStockDetails = components['schemas']['CaptureStockDetails']
export type CatalogueDraft = components['schemas']['CatalogueDraft']
export type CaptureCatalogueDraftRecord = components['schemas']['CaptureCatalogueDraftRecord']
export type CatalogueDraftUpdate = components['schemas']['CatalogueDraftUpdate']
export type CapturePartSpec = components['schemas']['CapturePartSpec']
export type CaptureListQuery = components['schemas']['CaptureListQuery']
export type InboxWorkflow = components['schemas']['InboxWorkflow']
export type InboxList = components['schemas']['InboxList']
export type CaptureRef = components['schemas']['CaptureRef']
export type CaptureQuantity = components['schemas']['CaptureQuantity']
export type CaptureLocation = components['schemas']['CaptureLocation']
export type CaptureAssignedLocation = components['schemas']['CaptureAssignedLocation']
export type CaptureAssignedLocationChange = components['schemas']['CaptureAssignedLocationChange']
export type CaptureGroupLocation = components['schemas']['CaptureGroupLocation']
export type CapturePartChoice = components['schemas']['CapturePartChoice']
export type CaptureDefaults = components['schemas']['CaptureDefaults']
export type CaptureContext = components['schemas']['CaptureContext']
export type CaptureLotContext = components['schemas']['CaptureLotContext']
export type CaptureContextRecord = components['schemas']['CaptureContextRecord']
export type CaptureEdit = components['schemas']['CaptureEdit']
export type CaptureObserve = components['schemas']['CaptureObserve']
export type CaptureObservation = components['schemas']['CaptureObservation']
export type CaptureSummary = components['schemas']['CaptureSummary']
export type CaptureList = components['schemas']['CaptureList']
export type CaptureSnapshot = components['schemas']['CaptureSnapshot']
export type RecordRef = components['schemas']['RecordRef']
export type RecordOperation = components['schemas']['RecordOperation']
export type RecordChange = components['schemas']['RecordChange']
export type CatalogueDraftChange = components['schemas']['CatalogueDraftChange']
export type RecordType = components['schemas']['RecordType']
export type RecordState = components['schemas']['RecordState']
export type RecordOrigin = components['schemas']['RecordOrigin']
export type RecordField = components['schemas']['RecordField']
export type RecordConfirmChange = components['schemas']['RecordConfirmChange']
export type RecordProposedValue = components['schemas']['RecordProposedValue']
export type RecordSources = components['schemas']['RecordSources']
export type RecordDraftOffer = components['schemas']['RecordDraftOffer']
export type RecordKeptOutput = components['schemas']['RecordKeptOutput']
export type BatchRecord = components['schemas']['BatchRecord']
export type BatchRecords = components['schemas']['BatchRecords']
export type RecordMapped = components['schemas']['RecordMapped']
export type RecordExistingLookupRequest = components['schemas']['RecordExistingLookupRequest']
export type RecordExistingValues = components['schemas']['RecordExistingValues']
export type ExistingPartHoldings = components['schemas']['ExistingPartHoldings']
export type BoughtAs = components['schemas']['BoughtAs']
export type BoughtAsBasis = components['schemas']['BoughtAsBasis']
export type LotBoughtAs = components['schemas']['LotBoughtAs']
export type CatalogueModel = components['schemas']['CatalogueModel']
export type CatalogueQuery = components['schemas']['CatalogueQuery']
export type CatalogueLocation = components['schemas']['CatalogueLocation']
export type CatalogueSupplier = components['schemas']['CatalogueSupplier']
export type CatalogueCategory = components['schemas']['CatalogueCategory']
export type CatalogueManufacturer = components['schemas']['CatalogueManufacturer']
export type CatalogueParameterTemplate = components['schemas']['CatalogueParameterTemplate']
export type CataloguePart = components['schemas']['CataloguePart']
export type CatalogueRecord = components['schemas']['CatalogueRecord']
export type CatalogueCoverage = components['schemas']['CatalogueCoverage']
export type CatalogueSearch = components['schemas']['CatalogueSearch']
export type CatalogueCandidates = components['schemas']['CatalogueCandidates']
export type CategoryMappings = components['schemas']['CategoryMappings']
export type ConnectionStatus = components['schemas']['ConnectionStatus']
export type HeaderWorkQuery = components['schemas']['HeaderWorkQuery']
export type HeaderWork = components['schemas']['HeaderWork']
export type InventoryCredentialReplace = components['schemas']['InventoryCredentialReplace']
export type InventoryCredential = components['schemas']['InventoryCredential']
export type AttentionItem = components['schemas']['AttentionItem']
export type BatchAttention = components['schemas']['BatchAttention']
export type InventoryModel = components['schemas']['InventoryModel']
export type InventoryPartSpec = components['schemas']['InventoryPartSpec']
export type InventoryMapping = components['schemas']['InventoryMapping']
export type SupportedEffectKind = components['schemas']['SupportedEffectKind']
export type SupportedEffectConflict = components['schemas']['SupportedEffectConflict']
export type SupportedEffectPreview = components['schemas']['SupportedEffectPreview']
export type PartOutput = components['schemas']['PartOutput']
export type MatchingStock = components['schemas']['MatchingStock']
export type EffectRecordCheck = components['schemas']['EffectRecordCheck']
export type EffectAnswers = components['schemas']['EffectAnswers']
export type HandAnswer = components['schemas']['HandAnswer']
export type HandRecord = components['schemas']['HandRecord']
export type StepRecord = components['schemas']['StepRecord']
export type SupportedEffectResult = components['schemas']['SupportedEffectResult']
export type ManualScope = components['schemas']['ManualScope']
export type ManualPrepareScope = components['schemas']['ManualPrepareScope']
export type ManualIssue = components['schemas']['ManualIssue']
export type ManualEffect = components['schemas']['ManualEffect']
export type ManualStockDetails = components['schemas']['ManualStockDetails']
export type ManualEvidenceArchive = components['schemas']['ManualEvidenceArchive']
export type ManualPreview = components['schemas']['ManualPreview']
export type ManualAttachment = components['schemas']['ManualAttachment']
export type ManualPartAttachment = components['schemas']['ManualPartAttachment']
export type ManualMediaEvidence = components['schemas']['ManualMediaEvidence']
export type ManualPreparationResult = components['schemas']['ManualPreparationResult']
export type PreparationIssuePage = components['schemas']['PreparationIssuePage']
export type ManualReviewResult = components['schemas']['ManualReviewResult']
export type ManualAccepted = components['schemas']['ManualAccepted']
export type ManualRunCommand = components['schemas']['ManualRunCommand']
export type EffectAnswer = components['schemas']['EffectAnswer']
export type ManualRecoveryCommand = components['schemas']['ManualRecoveryCommand']
export type HandRecordCommand = components['schemas']['HandRecordCommand']
export type ManualRun = components['schemas']['ManualRun']
export type ManualWorkspace = components['schemas']['ManualWorkspace']
export type ManualActivity = components['schemas']['ManualActivity']
export type CapturePurchaseOrder = components['schemas']['CapturePurchaseOrder']
export type ManualOrderPlan = components['schemas']['ManualOrderPlan']
export type PreparationNode = components['schemas']['PreparationNode']
export type PreparationTree = components['schemas']['PreparationTree']
export type ProcessingStageV2 = components['schemas']['ProcessingStageV2']
export type ProcessingCommandV5 = components['schemas']['ProcessingCommandV5']
export type ProcessingField = components['schemas']['ProcessingField']
export type ProcessingReliance = components['schemas']['ProcessingReliance']
export type CatalogueProposal = components['schemas']['CatalogueProposal']
export type ExamineIdentityV2 = components['schemas']['ExamineIdentityV2']
export type ExamineFactsV1 = components['schemas']['ExamineFactsV1']
export type ResearchIdentityV1 = components['schemas']['ResearchIdentityV1']
export type ResearchV1 = components['schemas']['ResearchV1']
export type ImagesV1 = components['schemas']['ImagesV1']
export type StageProposal = components['schemas']['StageProposal']
export type StagePublishedProposal = components['schemas']['StagePublishedProposal']
export type MatchNote = components['schemas']['MatchNote']
export type WebPageSource = components['schemas']['WebPageSource']
export type ProcessingSource = components['schemas']['ProcessingSource']
export type ProcessingBlocker = components['schemas']['ProcessingBlocker']
export type ProcessingActivity = components['schemas']['ProcessingActivity']
export type ProcessingStage = components['schemas']['ProcessingStage']
export type ProcessingState = components['schemas']['ProcessingState']
export type ProcessingStart = components['schemas']['ProcessingStart']
export type ProcessingCancellation = components['schemas']['ProcessingCancellation']
export type ProcessingAnswer = components['schemas']['ProcessingAnswer']
export type ProcessingAnswerV2 = components['schemas']['ProcessingAnswerV2']
export type QuestionStepValue = components['schemas']['QuestionStepValue']
export type QuestionStep = components['schemas']['QuestionStep']
export type ProcessingQuestion = components['schemas']['ProcessingQuestion']
export type ProcessingQuestionV2 = components['schemas']['ProcessingQuestionV2']
export type ProcessingAnswerSummary = components['schemas']['ProcessingAnswerSummary']
export type AnswerDelivery = components['schemas']['AnswerDelivery']
export type ProcessingJob = components['schemas']['ProcessingJob']
export type ProcessingSnapshot = components['schemas']['ProcessingSnapshot']
export type ProcessingReceipt = components['schemas']['ProcessingReceipt']
export type ProcessingReceiptV2 = components['schemas']['ProcessingReceiptV2']
export type ProcessingCommandReceipt = components['schemas']['ProcessingCommandReceipt']
export type ProcessingAnswerReceipt = components['schemas']['ProcessingAnswerReceipt']
export type FieldQuestion = components['schemas']['FieldQuestion']
export type FieldQuestions = components['schemas']['FieldQuestions']
export type FieldAnswer = components['schemas']['FieldAnswer']
export type FieldQuestionChanged = components['schemas']['FieldQuestionChanged']
export type OperatorIssueSeverity = components['schemas']['OperatorIssueSeverity']
export type OperatorIssueDisposition = components['schemas']['OperatorIssueDisposition']
export type OperatorIssue = components['schemas']['OperatorIssue']
export type OperatorReviewState = components['schemas']['OperatorReviewState']
export type OperatorLot = components['schemas']['OperatorLot']
export type OperatorRetiredLot = components['schemas']['OperatorRetiredLot']
export type OperatorInstruction = components['schemas']['OperatorInstruction']
export type OperatorReview = components['schemas']['OperatorReview']
export type IssueDisposition = components['schemas']['IssueDisposition']
export type BulkEdit = components['schemas']['BulkEdit']
export type OperatorImpact = components['schemas']['OperatorImpact']
export type BulkEditResult = components['schemas']['BulkEditResult']
export type Restructure = components['schemas']['Restructure']
export type RestructureResult = components['schemas']['RestructureResult']
export type InstructionEdit = components['schemas']['InstructionEdit']
export type MediaRecipe = components['schemas']['MediaRecipe']
export type MediaViewRecipe = components['schemas']['MediaViewRecipe']
export type MediaVersion = components['schemas']['MediaVersion']
export type MediaSnapshot = components['schemas']['MediaSnapshot']
export type MediaReceipt = components['schemas']['MediaReceipt']
export type MediaEdit = components['schemas']['MediaEdit']
export type MediaDatasheetFetch = components['schemas']['MediaDatasheetFetch']
export type MediaRemovalImpact = components['schemas']['MediaRemovalImpact']
export type LiveCursor = components['schemas']['LiveCursor']
export type LiveReadyCursor = components['schemas']['LiveReadyCursor']
export type LiveSubscribe = components['schemas']['LiveSubscribe']
export type LiveFrame = components['schemas']['LiveFrame']
export type Readiness = components['schemas']['Readiness']
export type AgentEffort = components['schemas']['AgentEffort']
export type AgentSelection = components['schemas']['AgentSelection']
export type AgentSettings = components['schemas']['AgentSettings']
export type AgentSettingsUpdate = components['schemas']['AgentSettingsUpdate']
export type AgentSettingsSaveReplay = components['schemas']['AgentSettingsSaveReplay']
export type AgentSettingsSaveResult = components['schemas']['AgentSettingsSaveResult']
export type AgentProviderSettings = components['schemas']['AgentProviderSettings']
export type AgentStageSelection = components['schemas']['AgentStageSelection']
export type AgentSessionList = components['schemas']['AgentSessionList']
export type AgentSessionQuery = components['schemas']['AgentSessionQuery']
export type AgentSessionCursor = components['schemas']['AgentSessionCursor']
export type AgentPauseUpdate = components['schemas']['AgentPauseUpdate']
export type AgentPause = components['schemas']['AgentPause']
export type AgentPauseAll = components['schemas']['AgentPauseAll']
export type InstructionDelivery = components['schemas']['InstructionDelivery']
export type AgentReadiness = components['schemas']['AgentReadiness']
export type ProviderStatus = components['schemas']['ProviderStatus']
export type ProviderStatusQuery = components['schemas']['ProviderStatusQuery']
export type ProviderSignInFailures = components['schemas']['ProviderSignInFailures']
export type ProviderCheckParams = components['schemas']['ProviderCheckParams']
export type ProviderCheck = components['schemas']['ProviderCheck']
export type ProviderCheckResult = components['schemas']['ProviderCheckResult']
export type CredentialCheck = components['schemas']['CredentialCheck']
export type CredentialHold = components['schemas']['CredentialHold']
export type CredentialHolds = components['schemas']['CredentialHolds']
export type CredentialRelease = components['schemas']['CredentialRelease']
export type CredentialReleased = components['schemas']['CredentialReleased']
export type CodexHoldCommand = components['schemas']['CodexHoldCommand']
export type CodexHoldPoll = components['schemas']['CodexHoldPoll']
export type CodexHoldStatus = components['schemas']['CodexHoldStatus']
export type CodexSignInCommandResult = components['schemas']['CodexSignInCommandResult']
export type AgentCatalogModel = components['schemas']['AgentCatalogModel']
export type AgentProviderCatalog = components['schemas']['AgentProviderCatalog']
export type AgentModelCatalog = components['schemas']['AgentModelCatalog']
export type AgentModelCatalogRefresh = components['schemas']['AgentModelCatalogRefresh']
export type AgentModelCatalogRefreshReceipt = components['schemas']['AgentModelCatalogRefreshReceipt']
export type BatchDefaultRecord = components['schemas']['BatchDefaultRecord']
export type BatchDefaults = components['schemas']['BatchDefaults']
export type BatchDefaultsUpdate = components['schemas']['BatchDefaultsUpdate']
export type CaptureCreationNotice = components['schemas']['CaptureCreationNotice']
export type BatchActivity = components['schemas']['BatchActivity']
export type BatchActivityQuery = components['schemas']['BatchActivityQuery']
export type SessionReplacement = components['schemas']['SessionReplacement']
export type SessionLatestStatus = components['schemas']['SessionLatestStatus']
export type SessionHistory = components['schemas']['SessionHistory']
export type SessionHistoryBrief = components['schemas']['SessionHistoryBrief']
export type SessionHistoryBriefRef = components['schemas']['SessionHistoryBriefRef']
export type SessionHistoryCursor = components['schemas']['SessionHistoryCursor']
export type SessionHistoryQuery = components['schemas']['SessionHistoryQuery']
export type RegroupMove = components['schemas']['RegroupMove']
export type LotFormingOutcome = components['schemas']['LotFormingOutcome']
export type SessionEnvelope = components['schemas']['SessionEnvelope']
export type SessionState = components['schemas']['SessionState']
export type SessionStatusArgs = components['schemas']['SessionStatusArgs']
export type SessionAskArgsV2 = components['schemas']['SessionAskArgsV2']
export type SessionAnswerStepValue = components['schemas']['SessionAnswerStepValue']
export type SessionAnswerPayload = components['schemas']['SessionAnswerPayload']
export type SessionReplyArgs = components['schemas']['SessionReplyArgs']
export type SessionReadInboxArgs = components['schemas']['SessionReadInboxArgs']
export type SessionFetchEvidenceArgs = components['schemas']['SessionFetchEvidenceArgs']
export type SessionStageProposeArgs = components['schemas']['SessionStageProposeArgs']
export type SessionUntaggedProposeArgs = components['schemas']['SessionUntaggedProposeArgs']
export type SessionInspectRegionArgs = components['schemas']['SessionInspectRegionArgs']
export type SessionMatchLogoArgs = components['schemas']['SessionMatchLogoArgs']
export type SessionPreviewImagesArgs = components['schemas']['SessionPreviewImagesArgs']
export type SessionProposeImagesArgs = components['schemas']['SessionProposeImagesArgs']
export type SessionToolImage = components['schemas']['SessionToolImage']
export type SessionStageAskArgs = components['schemas']['SessionStageAskArgs']
export type SessionFlagArgs = components['schemas']['SessionFlagArgs']
export type SessionKeepOutputArgs = components['schemas']['SessionKeepOutputArgs']
export type SessionCloseQuestionArgs = components['schemas']['SessionCloseQuestionArgs']
export type LotFlags = components['schemas']['LotFlags']
export type FlagResolution = components['schemas']['FlagResolution']
export type FlagResolutionReceipt = components['schemas']['FlagResolutionReceipt']
export type SessionRevisionV2 = components['schemas']['SessionRevisionV2']
export type RevisionChange = components['schemas']['RevisionChange']
export type SessionToolError = components['schemas']['SessionToolError']
export type SessionToolResult = components['schemas']['SessionToolResult']
export type SessionOutboxItem = components['schemas']['SessionOutboxItem']
export type SessionPhotoView = components['schemas']['SessionPhotoView']
export type SessionInboxItem = components['schemas']['SessionInboxItem']
export type SessionInboxSubmission = components['schemas']['SessionInboxSubmission']
export type SessionInboxReceipt = components['schemas']['SessionInboxReceipt']
export type SessionInboxQuery = components['schemas']['SessionInboxQuery']
export type SessionFailure = components['schemas']['SessionFailure']
export type SessionFailureSummary = components['schemas']['SessionFailureSummary']
export type SessionFailureCause = components['schemas']['SessionFailureCause']
export type RawOutputMeta = components['schemas']['RawOutputMeta']
export type RawOutputTurnSummary = components['schemas']['RawOutputTurnSummary']
export type RawOutputTurnList = components['schemas']['RawOutputTurnList']
export type RawOutputTurn = components['schemas']['RawOutputTurn']
export type EvidenceRegion = components['schemas']['EvidenceRegion']
export type EvidenceReadings = components['schemas']['EvidenceReadings']
export type AgentEvidenceReadings = components['schemas']['AgentEvidenceReadings']
export type CaptureEvidenceObservation = components['schemas']['CaptureEvidenceObservation']
export type RecordObservationArgs = components['schemas']['RecordObservationArgs']
export type ProposeLotArgs = components['schemas']['ProposeLotArgs']
export type RegroupArgs = components['schemas']['RegroupArgs']
export type LotFormingConflict = components['schemas']['LotFormingConflict']
export type SessionBrief = components['schemas']['SessionBrief']
export type SealedBrief = components['schemas']['SealedBrief']
export type BriefPage = components['schemas']['BriefPage']
export type SessionBriefPage = components['schemas']['SessionBriefPage']
export type SessionReadLotArgs = components['schemas']['SessionReadLotArgs']
export type SessionReadBriefBatchArgs = components['schemas']['SessionReadBriefBatchArgs']
export type SessionReadGuideArgs = components['schemas']['SessionReadGuideArgs']
export type SessionReadVocabularyArgs = components['schemas']['SessionReadVocabularyArgs']
export type CatalogueLookup = components['schemas']['CatalogueLookup']
export type SessionReadTagsArgs = components['schemas']['SessionReadTagsArgs']
export type TagLookup = components['schemas']['TagLookup']
export type ProcessingInputV7 = components['schemas']['ProcessingInputV7']
export type StageMode = components['schemas']['StageMode']
export type MatchOutcome = components['schemas']['MatchOutcome']
export type MatchBinding = components['schemas']['MatchBinding']
export type SealedMatch = components['schemas']['SealedMatch']
export type MatchKey = components['schemas']['MatchKey']
export type MatchIdentity = components['schemas']['MatchIdentity']
export type MatchCandidate = components['schemas']['MatchCandidate']
export type MatchLot = components['schemas']['MatchLot']
export type MatchQuestion = components['schemas']['MatchQuestion']
export type BatchMatch = components['schemas']['BatchMatch']
export type MatchWork = components['schemas']['MatchWork']
export type MatchAnswer = components['schemas']['MatchAnswer']
export type MatchBatchAnswer = components['schemas']['MatchBatchAnswer']
export type MatchAnswerReceipt = components['schemas']['MatchAnswerReceipt']
export type MatchCheck = components['schemas']['MatchCheck']
export type MatchReopen = components['schemas']['MatchReopen']
export type MatchCheckReceipt = components['schemas']['MatchCheckReceipt']
export type ProcessingImageCrop = components['schemas']['ProcessingImageCrop']
export type ProcessingImagesProposal = components['schemas']['ProcessingImagesProposal']
export type ProcessingImageSelectionItem = components['schemas']['ProcessingImageSelectionItem']
export type ProcessingImageSelection = components['schemas']['ProcessingImageSelection']
export type ProcessingImagesReview = components['schemas']['ProcessingImagesReview']
