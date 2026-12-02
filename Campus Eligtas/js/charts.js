// =====================================
// CAMPUS E-LIGTAS CHART SYSTEM
// =====================================



document.addEventListener(
"DOMContentLoaded",
function(){



let ctx =
document.getElementById(
"incidentChart"
);



if(ctx){



new Chart(

ctx,

{


type:"bar",



data:{


labels:[

"Fire",

"Earthquake",

"Medical",

"Security"

],



datasets:[

{

label:
"Number of Incidents",


data:[

12,
18,
8,
5

]

}

]


},



options:{


responsive:true,


plugins:{


legend:{


display:true


}


}



}



}

);



}





let pie =
document.getElementById(
"statusChart"
);



if(pie){



new Chart(

pie,

{


type:"doughnut",


data:{


labels:[

"Normal",

"Emergency",

"Maintenance"

],



datasets:[

{


data:[

12,
2,
1

]


}


]


}




}



);



}




});