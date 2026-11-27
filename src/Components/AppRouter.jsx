import React, { Component, lazy, Suspense } from "react";
import { useAppStore } from "../store/useAppStore.js";
import { resolveSafeRoute, deriveRouteBoundaryState } from "../utils/routeGuard.js";
import SuspenseLoader from "./ui/SuspenseLoader.jsx";
import PageTransition from "./ui/PageTransition.jsx";

const Inscripciones = lazy(() => import("./Inscripciones.jsx"));
const CambiosEstadoBemo = lazy(() => import("./CambioEstados.jsx"));
const AuditarEstadisticas = lazy(() => import("./AuditarEstadisticas.jsx"));
const Informacion = lazy(() => import("./Informacion.jsx"));
const BuscarIdInc = lazy(() => import("./BuscarIdInc.jsx"));
const ProgramasPorEstudiante = lazy(() => import("./ProgramasPorEstudiante.jsx"));
const Migrations = lazy(() => import("./Migrations.jsx"));
const Estudiante360 = lazy(() => import("./Estudiante360/Estudiante360.jsx"));
const JiraEscalationView = lazy(() => import("./JiraEscalation/JiraEscalationView.jsx"));

// Para componentes exportados de forma nombrada:
const UndoPublicationPage = lazy(() => import("./HerramientasAcademicos.jsx").then(module => ({ default: module.UndoPublicationPage })));
const FinalUserPage = lazy(() => import("./HerramientasAcademicos.jsx").then(module => ({ default: module.FinalUserPage })));
const ExtractGroupsPage = lazy(() => import("./HerramientasAcademicos.jsx").then(module => ({ default: module.ExtractGroupsPage })));
const StudentGroupsPage = lazy(() => import("./HerramientasAcademicos.jsx").then(module => ({ default: module.StudentGroupsPage })));
const AuditGroupStudentsPage = lazy(() => import("./HerramientasAcademicos.jsx").then(module => ({ default: module.AuditGroupStudentsPage })));

class RouteErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      lastResetKey: props.resetKey,
    };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  static getDerivedStateFromProps(nextProps, prevState) {
    return deriveRouteBoundaryState(nextProps, prevState);
  }

  componentDidCatch(error, info) {
    console.error("Error cargando la vista:", error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="content-container"
          style={{
            maxWidth: "560px",
            margin: "24px auto",
            textAlign: "center",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            alignItems: "center",
          }}
        >
          <h3 style={{ margin: 0 }}>No se pudo cargar esta sección</h3>
          <p style={{ margin: 0, color: "var(--on-surface-variant)", fontSize: "14px" }}>
            {this.state.error?.message || "Ocurrió un error al descargar o inicializar la vista."}
          </p>
          <button
            type="button"
            className="btn-primary"
            onClick={() => this.setState({ hasError: false, error: null })}
          >
            Reintentar
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

/**
 * AppRouter
 * Maps the activeComponent ID to its corresponding lazy-loaded page component.
 */
export default function AppRouter() {
  const activeComponent = useAppStore(state => state.activeComponent);
  const userRole = useAppStore(state => state.userRole);
  const safeRoute = resolveSafeRoute(activeComponent, userRole);
  
  const renderComponent = () => {
    switch (safeRoute) {
      case "estudiante-360":
        return <Estudiante360 key="estudiante-360" />;
      case "inscripciones-estudiante":
        return <Inscripciones key="inscripciones-estudiante" formType="estudiante" />;
      case "inscripciones-grupo":
        return <Inscripciones key="inscripciones-grupo" formType="grupo" />;
      case "inscripciones-multi":
        return <Inscripciones key="inscripciones-multi" formType="multi" />;
      case "inscripciones-especificos":
        return <Inscripciones key="inscripciones-especificos" formType="especificos" />;
      case "cambios-estado":
        return <CambiosEstadoBemo key="cambios-estado" />;
      case "auditar-estadisticas":
        return <AuditarEstadisticas key="auditar-estadisticas" />;
      case "informacion":
        return <Informacion key="informacion" />;
      case "buscar-id":
        return <BuscarIdInc key="buscar-id" />;
      case "programas-estudiante":
        return <ProgramasPorEstudiante key="programas-estudiante" />;
      case "migraciones":
        return <Migrations key="migraciones" />;
      case "escalamiento-jira":
        return <JiraEscalationView key="escalamiento-jira" />;
      case "herramientas-academicos":
      case "herramientas-undo":
        return <UndoPublicationPage key="herramientas-undo" />;
      case "herramientas-final":
        return <FinalUserPage key="herramientas-final" />;
      case "herramientas-extraer":
        return <ExtractGroupsPage key="herramientas-extraer" />;
      case "herramientas-estudiante":
        return <StudentGroupsPage key="herramientas-estudiante" />;
      case "herramientas-auditar-grupo":
        return <AuditGroupStudentsPage key="herramientas-auditar-grupo" />;
      default:
        return <Estudiante360 key="estudiante-360" />;
    }
  };

  return (
    <PageTransition transitionKey={safeRoute}>
      <RouteErrorBoundary resetKey={safeRoute}>
        <Suspense key={safeRoute} fallback={<SuspenseLoader />}>
          {renderComponent()}
        </Suspense>
      </RouteErrorBoundary>
    </PageTransition>
  );
}
