document.addEventListener("DOMContentLoaded", function(){

    console.log(
        "Campus E-LIGTAS System Loaded Successfully"
    );

});

function confirmAlert(){

    let result = confirm(
        "Confirm this emergency alert and forward to DRRM Team?"
    );


    if(result){

        alert(
            "Emergency confirmed. DRRM Team has been notified."
        );


        updateAlertStatus("Confirmed");

    }

}




function rejectAlert(){

    let result = confirm(
        "Reject this emergency alert?"
    );


    if(result){

        alert(
            "Alert rejected and recorded."
        );


        updateAlertStatus("Rejected");

    }

}





function updateAlertStatus(status){


    let statusElement =
    document.getElementById("alertStatus");


    if(statusElement){

        statusElement.innerHTML = status;

    }


}


function showNotification(message,type){


    let notification =
    document.createElement("div");


    notification.className =
    "alert alert-" + type;


    notification.innerHTML =
    message;


    document.body.prepend(notification);



    setTimeout(function(){

        notification.remove();

    },3000);



}

function logout(){


    let confirmLogout =
    confirm(
        "Are you sure you want to logout?"
    );


    if(confirmLogout){

        window.location.href =
        "index.html";

    }


}



function displayDate(){


    let date =
    new Date();


    let element =
    document.getElementById(
        "currentDate"
    );


    if(element){

        element.innerHTML =
        date.toLocaleString();

    }


}


setInterval(
    displayDate,
    1000
);


function checkNodeStatus(){


    let nodes =
    document.querySelectorAll(
        ".node-status"
    );



    nodes.forEach(function(node){


        let random =
        Math.random();


        if(random > 0.8){

            node.innerHTML =
            "Offline";


            node.className =
            "badge bg-danger";


        }
        else{


            node.innerHTML =
            "Online";


            node.className =
            "badge bg-success";


        }



    });


}


setInterval(
    checkNodeStatus,
    10000
);