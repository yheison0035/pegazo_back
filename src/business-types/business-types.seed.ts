// Semilla inicial de la configuración de tipos de negocio. Se copia UNA vez a la
// BD (BusinessTypeConfig) desde el mapa que antes vivía solo en el front
// (businessTypes.js). A partir de ahí, la BD es la fuente de verdad y la
// plataforma la edita; esta semilla solo crea las filas que aún no existen.
export const BUSINESS_TYPE_LABELS: Record<string, string> = {
  COMERCIO: 'Comercio',
  FERIA: 'Feria',
  TELEVENTAS: 'Televentas',
  RESTAURANTE: 'Restaurante',
  SERVICIOS: 'Servicios',
  BARBERIA: 'Barbería',
  ECOMMERCE: 'Ecommerce',
  DISTRIBUCION: 'Distribución',
  DISTRIBUIDORA: 'Distribuidora',
  ODONTOLOGIA: 'Odontología',
  SUPERMERCADO: 'Supermercado',
  DROGUERIA: 'Droguería',
  ROPA: 'Ropa',
  CALZADO: 'Calzado',
  ACCESORIOS: 'Accesorios y coleccionables',
  FRUVER: 'Fruver',
  FLORISTERIA: 'Floristería',
  PANALERIA: 'Pañalería',
  COMIDA_RAPIDA: 'Comida rápida',
  CAFETERIA: 'Cafetería',
  CARNICERIA: 'Carnicería',
  LAVADO_VEHICULOS: 'Lavado de vehículos',
  CANCHAS_SINTETICAS: 'Canchas sintéticas',
  GUARDA_CASCOS: 'Guarda cascos',
  PARQUEADERO: 'Parqueadero',
  BAR: 'Bar',
  FERRETERIA: 'Ferretería',
  GIMNASIO: 'Gimnasio',
  LAVANDERIA: 'Lavandería',
  LICORERA: 'Licorera',
  PANADERIA: 'Panadería',
  PAPELERIA: 'Papelería',
  PESCADERIA: 'Pescadería',
  PETSHOP: 'Petshop',
  PIZZERIA: 'Pizzería',
  TALLER_MECANICO: 'Taller mecánico',
  TECNOLOGIA: 'Tecnología',
  VETERINARIA: 'Veterinaria',
  ASADERO: 'Asadero / Pollería',
  FINANCIERA: 'Financiera / Créditos',
  INMOBILIARIA: 'Inmobiliaria',
  CUADROS: 'Cuadros y arte',
};

const RETAIL = [
  'locals', 'users', 'categories', 'brands', 'providers', 'inventory',
  'purchases', 'customers', 'cartera', 'impuestos', 'sales', 'delivered_sales',
  'returns', 'cash', 'expenses', 'payables', 'statistics',
];
const PERECEDERO = [
  'locals', 'users', 'categories', 'providers', 'inventory', 'purchases',
  'customers', 'cartera', 'impuestos', 'sales', 'delivered_sales', 'cash',
  'expenses', 'payables', 'statistics',
];
const COMIDA = [
  'locals', 'users', 'categories', 'providers', 'inventory', 'supplies', 'purchases',
  'customers', 'cartera', 'impuestos', 'mesas', 'kitchen', 'sales', 'delivered_sales',
  'cash', 'expenses', 'payables', 'statistics',
];

export const BUSINESS_TYPE_MODULES: Record<string, string[]> = {
  COMERCIO: RETAIL,
  SUPERMERCADO: RETAIL,
  DROGUERIA: RETAIL,
  ROPA: RETAIL,
  CALZADO: RETAIL,
  // Accesorios / coleccionables: retail de mostrador (peluches, figuras de
  // anime, vasos-figura, slime, llaveros) con marcas/franquicias y devoluciones.
  ACCESORIOS: RETAIL,
  // Pañalería: retail con variantes (tallas/etapas de pañal, ropa de bebé) +
  // fidelización (cliente recurrente).
  PANALERIA: [...RETAIL, 'loyalty'],
  FRUVER: PERECEDERO,
  CARNICERIA: PERECEDERO,
  CAFETERIA: PERECEDERO,
  FLORISTERIA: [
    'locals', 'users', 'categories', 'providers', 'inventory', 'purchases',
    'customers', 'cartera', 'impuestos', 'quotes', 'sales', 'delivered_sales',
    'cash', 'expenses', 'payables', 'statistics',
  ],
  FERIA: [
    'locals', 'users', 'categories', 'providers', 'inventory', 'purchases', 'customers', 'cartera', 'impuestos',
    'sales', 'delivered_sales', 'returns', 'cash', 'expenses', 'payables', 'statistics',
  ],
  RESTAURANTE: COMIDA,
  COMIDA_RAPIDA: COMIDA,
  SERVICIOS: [
    'locals', 'users', 'categories', 'brands', 'providers', 'inventory',
    'purchases', 'customers', 'cartera', 'impuestos', 'loyalty', 'services', 'appointments',
    'sales', 'delivered_sales', 'cash', 'expenses', 'payables', 'employee-charges', 'statistics',
  ],
  // Barbería: IDÉNTICA a SERVICIOS (mismos módulos) — un tipo propio para que se
  // identifique como "Barbería" sin cambiar la operación de un barbería real.
  BARBERIA: [
    'locals', 'users', 'categories', 'brands', 'providers', 'inventory',
    'purchases', 'customers', 'cartera', 'impuestos', 'loyalty', 'services', 'appointments',
    'sales', 'delivered_sales', 'cash', 'expenses', 'payables', 'employee-charges', 'statistics',
  ],
  ODONTOLOGIA: [
    'locals', 'users', 'categories', 'providers', 'inventory', 'purchases',
    'customers', 'cartera', 'impuestos', 'loyalty', 'services', 'appointments', 'quotes', 'clinical',
    'sales', 'delivered_sales', 'cash', 'expenses', 'payables', 'employee-charges', 'statistics',
  ],
  TELEVENTAS: [
    'locals', 'users', 'categories', 'brands', 'providers', 'inventory',
    'purchases', 'customers', 'cartera', 'impuestos', 'quotes', 'sales',
    'delivered_sales', 'returns', 'expenses', 'payables', 'statistics',
  ],
  ECOMMERCE: [
    'locals', 'users', 'categories', 'brands', 'providers', 'inventory',
    'purchases', 'customers', 'cartera', 'impuestos', 'sales', 'delivered_sales',
    'returns', 'expenses', 'payables', 'statistics',
  ],
  DISTRIBUCION: [
    'locals', 'users', 'categories', 'brands', 'providers', 'inventory',
    'purchases', 'customers', 'cartera', 'impuestos', 'quotes', 'sales', 'delivered_sales',
    'returns', 'expenses', 'payables', 'statistics',
  ],
  // Distribuidora (mayorista: masa/alimentos y cualquier distribuidor que
  // PRODUCE y distribuye). B2B con cotización y venta a crédito, por peso, e
  // Insumos (materia prima + recetas) para controlar la producción.
  DISTRIBUIDORA: [
    'locals', 'users', 'categories', 'brands', 'providers', 'inventory', 'supplies',
    'purchases', 'customers', 'cartera', 'impuestos', 'quotes', 'sales', 'delivered_sales',
    'returns', 'expenses', 'payables', 'statistics',
  ],

  // ---- Servicios con agenda / recurso ----
  // Lavado de vehículos: como SERVICIOS (turnos, comisión al lavador,
  // fidelización) + venta de productos (ceras, ambientadores).
  LAVADO_VEHICULOS: [
    'locals', 'users', 'categories', 'providers', 'inventory', 'purchases',
    'customers', 'cartera', 'impuestos', 'loyalty', 'services', 'appointments',
    'sales', 'delivered_sales', 'cash', 'expenses', 'payables', 'employee-charges', 'statistics',
  ],
  // Canchas sintéticas: cada cancha es un recurso con agenda; reserva por hora.
  // Vende bebidas / alquiler de implementos como productos.
  CANCHAS_SINTETICAS: [
    'locals', 'users', 'categories', 'providers', 'inventory', 'purchases',
    'customers', 'cartera', 'impuestos', 'loyalty', 'memberships', 'services', 'appointments',
    'sales', 'delivered_sales', 'cash', 'expenses', 'payables', 'statistics',
  ],
  // Guarda cascos: TODO desde 'storage' (un solo punto de cobro). Sin 'sales',
  // 'cartera' ni 'services' para no duplicar el cobro.
  GUARDA_CASCOS: [
    'locals', 'users', 'categories', 'providers', 'inventory', 'purchases',
    'customers', 'impuestos', 'loyalty', 'memberships', 'storage',
    'delivered_sales', 'cash', 'expenses', 'payables', 'statistics',
  ],
  // Parqueadero: TODO se cobra desde 'parking' (ingreso/salida/factura), como
  // guarda cascos → NO lleva 'sales' para evitar doble punto de cobro.
  PARQUEADERO: [
    'locals', 'users', 'parking', 'customers', 'memberships', 'categories',
    'inventory', 'providers', 'purchases', 'impuestos', 'loyalty',
    'delivered_sales', 'cash', 'expenses', 'payables', 'statistics',
  ],

  // ---- Verticales completadas 28/10/2026 (antes solo etiqueta) ----
  // Panadería: retail con proveedores, marcas, insumos/recetas (producción básica)
  // y venta por unidad o por peso (pan por libra).
  PANADERIA: [...RETAIL, 'supplies', 'loyalty'],
  // Pescadería: perecedero por peso (como carnicería).
  PESCADERIA: PERECEDERO,
  LICORERA: RETAIL,
  PAPELERIA: RETAIL,
  PETSHOP: [...RETAIL, 'loyalty'],
  FERRETERIA: [...RETAIL, 'quotes'],
  // Tecnología / celulares: retail con cotizaciones y devoluciones (garantía).
  TECNOLOGIA: [...RETAIL, 'quotes'],
  // Comida: salón + cocina. Asadero vende por porción/peso (perfil de producto).
  ASADERO: COMIDA,
  BAR: COMIDA,
  PIZZERIA: COMIDA,
  // Servicios con agenda: entrenador / mecánico / veterinario.
  GIMNASIO: [
    'locals', 'users', 'categories', 'brands', 'providers', 'inventory',
    'purchases', 'customers', 'cartera', 'impuestos', 'loyalty', 'memberships',
    'services', 'appointments', 'sales', 'delivered_sales', 'cash', 'expenses',
    'payables', 'employee-charges', 'statistics',
  ],
  TALLER_MECANICO: [
    'locals', 'users', 'categories', 'brands', 'providers', 'inventory',
    'purchases', 'customers', 'cartera', 'impuestos', 'quotes', 'services',
    'appointments', 'sales', 'delivered_sales', 'cash', 'expenses', 'payables',
    'employee-charges', 'statistics',
  ],
  VETERINARIA: [
    'locals', 'users', 'categories', 'brands', 'providers', 'inventory',
    'purchases', 'customers', 'cartera', 'impuestos', 'loyalty', 'services',
    'appointments', 'quotes', 'clinical', 'sales', 'delivered_sales', 'cash',
    'expenses', 'payables', 'employee-charges', 'statistics',
  ],
  // Lavandería: órdenes como servicios + venta de productos, sin agenda.
  LAVANDERIA: [
    'locals', 'users', 'categories', 'providers', 'inventory', 'purchases',
    'customers', 'cartera', 'impuestos', 'loyalty', 'services', 'sales',
    'delivered_sales', 'cash', 'expenses', 'payables', 'statistics',
  ],
  // Financiera / créditos: TODO gira alrededor del préstamo ('prestamos').
  // Sin 'sales', 'inventory' ni 'cartera' (el fiado de ventas no aplica): el
  // dinero entra por abonos y sale por desembolsos, ambos registrados en caja.
  FINANCIERA: [
    'locals', 'users', 'customers', 'prestamos', 'cash', 'expenses', 'payables',
    'employee-charges', 'statistics',
  ],
  // Inmobiliaria: catálogo de inmuebles + propietarios + prospectos (dominio
  // propio). Sin inventory/sales. Contratos/recaudo: fase futura.
  INMOBILIARIA: [
    'locals', 'users', 'properties', 'property-owners', 'leads', 'customers',
    'expenses', 'payables', 'statistics',
  ],
  // Cuadros y arte (lienzos, fotos personalizadas, imágenes religiosas…). Vende
  // productos por categoría con POS presencial y proveedores (lienzos, marcos,
  // tintas). La tienda online y su checkout (p. ej. por WhatsApp) se habilitan
  // por empresa (websiteEnabled + dominio), aparte del POS; no van en esta lista.
  CUADROS: [
    'locals', 'users', 'categories', 'providers', 'inventory', 'customers',
    'sales', 'delivered_sales', 'statistics', 'blog',
  ],
};

// RELACIÓN ENTRE MÓDULOS (dependencias duras). Un módulo "hijo" es una
// sub-función de su(s) "padre(s)" y no debe quedar solo. Espejo EXACTO de
// MODULE_DEPENDENCIES del front (admin_europeatvstore/src/config/modules.js):
// el menú se poda allí; aquí se valida que ningún tipo del seed quede mal
// armado. Se deja fuera a propósito `delivered_sales` (historial de CUALQUIER
// punto de cobro: también storage/parking, no solo sales).
export const MODULE_DEPENDENCIES: Record<string, string[]> = {
  brands: ['inventory'],
  supplies: ['inventory'],
  purchases: ['inventory', 'providers'],
  'catalog-web': ['inventory'],
  returns: ['sales'],
  cartera: ['sales'],
  layaway: ['sales', 'inventory'],
  loyalty: ['customers'],
  memberships: ['customers'],
  appointments: ['services'],
  clinical: ['appointments'],
  kitchen: ['mesas'],
  orders: ['website'],
  'property-owners': ['properties'],
  leads: ['properties'],
};
